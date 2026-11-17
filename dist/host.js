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
var CHECK_ORDER = ["target", "access", "masterSwitch", "capability", "endpoint", "rateLimit", "send"];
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
    let gate = null;
    let gatedTarget = null;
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
        gate,
        target: gatedTarget,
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
      gate = "writePerm";
      gatedTarget = request.target;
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
  let everReady = false;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvZGVsaXZlcnkvZGVsaXZlcnkudHMiLCAic3JjL29uZWJvdC9hY3Rpb24udHMiLCAic3JjL2RlbGl2ZXJ5L3BvbGljeS50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9vbmVib3QvaGlzdG9yeS50cyIsICJzcmMvY29yZS9zdG9yZS9hY2Nlc3MudHMiLCAic3JjL3N0b3JlL2F1ZGl0LnRzIiwgInNyYy9zdG9yZS9iYWNrZmlsbC50cyIsICJzcmMvc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvc3RvcmUvZmVlZC50cyIsICJzcmMvc3RvcmUvaW5ncmVzcy50cyIsICJzcmMvc3RvcmUvcnVudGltZS50cyIsICJzcmMvaG9zdC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4MTMxXHU2NTRGXHVGRjFBdG9rZW5cdTMwMDFcdTVCQzZcdTc4MDFcdTMwMDFDb29raWUgXHU0RTBEXHU4QkI4XHU1MzlGXHU2ODM3XHU1MUZBXHU3M0IwXHU1NzI4XHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU5MUNDXHUzMDAyXHJcblxyXG4vKiogXHU1NkZBXHU1QjlBXHU4OUM0XHU1MjE5XHVGRjFBXHU1RTM4XHU4OUMxXHU3Njg0XHUzMDBDXHU3NzBCXHU4RDc3XHU2NzY1XHU1QzMxXHU2NjJGXHU1QkM2XHU5NEE1XHUzMDBEXHU3Njg0XHU1MTk5XHU2Q0Q1XHVGRjBDXHU0RTAwXHU1RjhCXHU2MkI5XHU2MjEwICoqKlx1MzAwMiAqL1xyXG5jb25zdCBQQVRURVJOUzogUmVhZG9ubHlBcnJheTxyZWFkb25seSBbUmVnRXhwLCBzdHJpbmddPiA9IFtcclxuICAvLyBBdXRob3JpemF0aW9uOiBCZWFyZXIgeHh4XHVGRjA4XHU4OTgxXHU1MTQ4XHU0RThFXHU0RTBCXHU5NzYyXHU3Njg0IGtleT12YWx1ZVx1RkYwQ1x1NTQyNlx1NTIxOVx1NTNFQVx1NTI2OSBcIkJlYXJlclwiIFx1ODhBQlx1NjJCOVx1NjM4OVx1RkYwOVxyXG4gIFsvKEF1dGhvcml6YXRpb25bXCInXT9cXHMqWzo9XVxccypbXCInXT8pKD86QmVhcmVyXFxzKyk/W0EtWmEtejAtOS5ffisvPS1dezgsfS9naSwgJyQxKioqJ10sXHJcbiAgLy8ga2V5PXZhbHVlIC8ga2V5OiB2YWx1ZVxyXG4gIFsvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSwgJyQxKioqJ10sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBRUSBcdTdGNTFcdTUxNzNcdUZGMDhPbmVCb3RcdUZGMDlcdTc2ODRcdThGREVcdTYzQTVcdTkwM0JcdThGOTFcdTVERjJcdTc5RkJcdTk2NjRcdUZGMENcdTdCNDlcdTc3NDBcdTkxQ0RcdTUxOTlcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdTYzMDFcdTY3MDlcdTRFRkJcdTRGNTVcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdUZGMENcclxuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcclxuLy8gXHU0RTBEXHU4QkE0XHU5NzYyXHU2NzdGIFVJXHVGRjBDXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyBybVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlLCBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVEZWxpdmVyeSB9IGZyb20gJy4uL2RlbGl2ZXJ5L2RlbGl2ZXJ5LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IERlbGl2ZXJ5LCBEZWxpdmVyeUFjY2VzcyB9IGZyb20gJy4uL2RlbGl2ZXJ5L2RlbGl2ZXJ5LmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBET1dOTE9BRF9QQUdFLCByZWFkT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IERldGVjdGVkRW5kcG9pbnQsIEluc3RhbGxJbmZvIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFNYW5hZ2VyLCBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBBdHRhY2hSZXN1bHQsIFNub3dMdW1hTWFuYWdlciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTk3NjJcdTY3N0YgL3N0YXR1cyBcdThGRDRcdTU2REVcdTc2ODRcdTVCOENcdTY1NzRcdTVGRUJcdTcxNjdcdUZGMDhcdTUyNERcdTdBRUYgc3JjL2NsaWVudC9hcGkudHMgXHU3Njg0IFN0YXR1c1BheWxvYWQgXHU0RTBFXHU2QjY0XHU1QkY5XHU1RTk0XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUGFuZWxTdGF0dXMge1xyXG4gIG9rOiB0cnVlXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMDhcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdUZGMUJcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgc25vd2x1bWE6IHtcclxuICAgIGRpcjogc3RyaW5nXHJcbiAgICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAgIHJlYXNvbjogc3RyaW5nXHJcbiAgICB2ZXJzaW9uOiBzdHJpbmdcclxuICAgIC8qKiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUyMzBcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1OEJDQVx1NjVBRFx1NzUyOFx1RkYxQVx1N0FFRlx1NTNFM1x1OTE0RFx1NTcyOFx1NTRFQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgZW5kcG9pbnRGb3VuZDogYm9vbGVhblxyXG4gICAgaHR0cFVybDogc3RyaW5nXHJcbiAgICB3c1VybDogc3RyaW5nXHJcbiAgICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgICBydW5uaW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU5NzYyXHU2NzdGXHU1MjFBXHU3MEI5XHU0RTg2XHUzMDBDXHU1NDJGXHU1MkE4XHUzMDBEXHVGRjBDXHU4RkQ4XHU1NzI4XHU3QjQ5XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICBzdGFydGluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1NkJDRlx1NkIyMVx1NTQyRlx1NTJBOCBEU0ggXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHVGRjA4XHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjA5XHUzMDAyICovXHJcbiAgICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAgIC8qKiBcdTY2MkZcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICAgIG93bnM6IGJvb2xlYW5cclxuICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1OEZEOVx1NEUwMFx1NEZBN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzUyOFx1NUI4M1x1NTIyNFx1NjVBRFx1MzAwQ1x1ODBGRFx1NEUwRFx1ODBGRFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1MzAwMiAqL1xyXG4gICAgd2VidWk6IHtcclxuICAgICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1MzAwMiAqL1xyXG4gICAgICB1cmw6IHN0cmluZ1xyXG4gICAgICAvKiogXHU2M0QyXHU0RUY2XHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU0RTBEXHU1MThEXHU3NTI4XHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcdTY1RjZcdTc2ODRcdTRFMDBcdTUzRTVcdTRFQkFcdThCRERcdTMwMDIgKi9cclxuICAgICAgbWVzc2FnZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTcyQjZcdTYwMDFcdTUyMDZcdTdDN0JcdUZGMUF1bmtub3duIC8gdW5hdXRob3JpemVkIC8gbXVzdC1jaGFuZ2UgLyBsb2NrZWQgLyBzdGFsZSBcdTdCNDlcdTMwMDIgKi9cclxuICAgICAgY29kZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbiAgICB9XHJcbiAgICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgICBhdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIH1cclxuICBjb25maWdGaWxlOiBzdHJpbmdcclxuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xyXG4gIGxvZ3M6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYxQVx1OERFRlx1NzUzMVx1NUM0Mlx1OTAxMFx1NEUyQVx1OEY2Q1x1NTNEMVx1RkYwQ1x1ODFFQVx1OEVBQlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQnJlc29sdmUgXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1REYyXHU1QzNEXHU1MjlCXHU1MDVBXHU4RkM3XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWFcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU2NUU1XHU1RkQ3XHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvbG9nc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ3MobGltaXQ/OiBudW1iZXIpOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH1cclxuICAvKiogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjA4XHU5MTREXHU3RjZFICsgXHU2NUU1XHU1RkQ3ICsgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU5NzYyXHU2NzdGXHUzMDBDXHU4QzAzXHU4QkQ1XHUzMDBEXHU2MzA5XHU5NEFFXHU3NTI4XHUzMDAyICovXHJcbiAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU2ODIxXHU5QThDXHU2N0QwXHU0RTJBXHU3NkVFXHU1RjU1XHU2NjJGXHU0RTBEXHU2NjJGXHU4MEZEXHU3NTI4XHU3Njg0IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHU4RjkzXHU1MTY1XHU2ODQ2XHU4RkI5XHU0RTBBXHU3Njg0XHU1MzczXHU2NUY2XHU2OEMwXHU2N0U1XHVGRjBDXHU0RTBEXHU1MkE4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA5XHUzMDAyICovXHJcbiAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NSBob29rXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTZDRThcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT5cclxuICAvKiogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjA4XHU1NDExXHU1QkZDXHU3QjJDIDUgXHU2QjY1XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTkxQ0RcdTdGNkUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHUzMDAxXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NzNCMFx1OEJGQiBPbmVCb3QgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1NkRFXHU4ODY1XHU2QkNGXHU2QjIxXHU5MEZEXHU1M0Q2XHU2NzAwXHU2NUIwXHU5MTREXHU3RjZFXHVGRjBDXHU2NTM5XHU3QUVGXHU1M0UzXHU1NDBFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludFxyXG4gIC8qKiBcdTU1MkZcdTRFMDBcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdUZGMUFcdTgxRUFcdTZENEJcdTRFMEVcdTU0MEVcdTdFRUQgU2Vzc2lvbiAvIEF1dG9tYXRpb24gLyBUYXNrIFx1NTE3MVx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQVx1NUI5RVx1NEY4Qlx1MzAwMiAqL1xyXG4gIGRlbGl2ZXJ5OiBEZWxpdmVyeVxyXG59XHJcblxyXG4vKiogXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU5MUNEXHU4QkQ1XHU3QTk3XHU1M0UzXHU0RTBFXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFBUVEgXHU3NjdCXHU1RjU1XHU2MTYyXHU2NUY2XHU1OTFBXHU3QjQ5XHU0RTAwXHU0RjFBXHU1MTNGXHVGRjBDXHU4RDg1XHU2NUY2XHU1QzMxXHU2NTNFXHU1RjAzXHUzMDAyICovXHJcbmNvbnN0IEFVVE9fQVRUQUNIX1dJTkRPVyA9IDYwMDAwXHJcbmNvbnN0IEFVVE9fQVRUQUNIX0lOVEVSVkFMID0gMTAwMDBcclxuXHJcbi8qKiBcdTZCQ0ZcdTRFMkFcdTVCNTdcdTZCQjVcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVDNTVcdTc5M0FcdTU0MERcdUZGMUFcdTk1MkVcdTY2MkZcdTYyQ0RcdTVFNzNcdTU0MEVcdTc2ODRcdThERUZcdTVGODRcdUZGMENcdTUwM0NcdTY2MkZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdTU0MERcdTVCNTdcdTMwMDIgKi9cclxuY29uc3QgQ09ORklHX0xBQkVMUzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHtcclxuICBib3RRUTogJ1x1NTJBOVx1NjI0QiBRUSBcdTUzRjcnLFxyXG4gIHVzZXJRUTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjcnLFxyXG4gIGF1dG9BdHRhY2g6ICdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjUnLFxyXG4gICdzbm93bHVtYS5kaXInOiAnU25vd0x1bWEgXHU3NkVFXHU1RjU1JyxcclxuICAnc25vd2x1bWEuYXV0b1N0YXJ0JzogJ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCcsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUG9ydCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTMnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsXHJcbiAgJ3Nub3dsdW1hLnBhc3N3b3JkQXV0byc6ICdcdTVCQzZcdTc4MDFcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTY4MDdcdThCQjAnLFxyXG59XHJcblxyXG4vKiogXHU5MTREXHU3RjZFXHU1MDNDXHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1RjYyXHU2MDAxXHVGRjA4XHU1MzlGXHU1OUNCXHU3QzdCXHU1NzhCXHU1MzczXHU1M0VGXHVGRjBDXHU2QkQ0XHU4RjgzXHU3NTI4XHU0RTI1XHU2ODNDXHU3NkY4XHU3QjQ5XHVGRjA5XHUzMDAyICovXHJcbnR5cGUgQ29uZmlnVmFsdWUgPSBzdHJpbmcgfCBudW1iZXIgfCBib29sZWFuXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU2MkNEXHU1RTczXHU2MjEwXHUzMDBDXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0IFx1MjE5MiBcdTUwM0NcdTMwMERcdUZGMENcdTY1QjlcdTRGQkZcdTkwMTBcdTk4NzlcdTZCRDRcdThGODNcdTMwMDJcclxuICogQHBhcmFtIGNmZyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0XHU0RTBFXHU1QkY5XHU1RTk0XHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmbGF0dGVuQ29uZmlnKGNmZzogTHVtYUNvbmZpZyk6IEFycmF5PFtzdHJpbmcsIENvbmZpZ1ZhbHVlXT4ge1xyXG4gIHJldHVybiBbXHJcbiAgICBbJ2JvdFFRJywgY2ZnLmJvdFFRXSxcclxuICAgIFsndXNlclFRJywgY2ZnLnVzZXJRUV0sXHJcbiAgICBbJ2F1dG9BdHRhY2gnLCBjZmcuYXV0b0F0dGFjaF0sXHJcbiAgICBbJ3Nub3dsdW1hLmRpcicsIGNmZy5zbm93bHVtYS5kaXJdLFxyXG4gICAgWydzbm93bHVtYS5hdXRvU3RhcnQnLCBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQb3J0JywgY2ZnLnNub3dsdW1hLndlYnVpUG9ydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnLCBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZF0sXHJcbiAgICBbJ3Nub3dsdW1hLnBhc3N3b3JkQXV0bycsIGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG9dLFxyXG4gIF1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NTAzQ1x1OEY2Q1x1NjIxMFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTk3RFx1OEJGQlx1NzY4NFx1NjU4N1x1NjcyQ1x1RkYxQVx1N0E3QVx1NEUzMlx1NjYzRVx1NzkzQSAoXHU3QTdBKVx1RkYwQ1x1NUI1N1x1N0IyNlx1NEUzMlx1NUUyNlx1NUYxNVx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU5MTREXHU3RjZFXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUM1NVx1NzkzQVx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0Q29uZmlnVmFsdWUodmFsdWU6IENvbmZpZ1ZhbHVlIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkgcmV0dXJuICcoXHU2NUUwKSdcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlID8gSlNPTi5zdHJpbmdpZnkodmFsdWUpIDogJyhcdTdBN0EpJ1xyXG4gIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTkxNERcdTdGNkVcdTUzRDhcdTY2RjRcdThCRjRcdTY2MEVcdUZGMUFcdTUzRUFcdTUyMTdcdTUxRkFcdTUyNERcdTU0MEVcdTRFMERcdTU0MENcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTVFNzZcdTVFMjZcdTRFMEFcdTY1RTdcdTUwM0NcdTU0OENcdTY1QjBcdTUwM0NcdTMwMDJcclxuICogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU0RTBEXHU2MjUzXHU1MzcwXHU2NjBFXHU2NTg3XHVGRjA4XHU2NUIwXHU2NUU3XHU1MDNDXHU5MEZEXHU0RTBEXHU1MUZBXHU3M0IwXHVGRjA5XHVGRjBDXHU1M0VBXHU4QkY0XHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU4OEFCXHU2NTM5XHU1MkE4XHUzMDAyXHJcbiAqIEBwYXJhbSBiZWZvcmUgXHU0RkREXHU1QjU4XHU1MjREXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBhZnRlciBcdTRGRERcdTVCNThcdTU0MEVcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1RjYyXHU1OTgyIGBcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3OiBcIjExMVwiIFx1MjE5MiBcIjIyMlwiXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzOiA1MDk5IFx1MjE5MiA2MDAwYFx1RkYxQlx1NjVFMFx1NTNEOFx1NTMxNlx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVzY3JpYmVDb25maWdDaGFuZ2VzKGJlZm9yZTogTHVtYUNvbmZpZywgYWZ0ZXI6IEx1bWFDb25maWcpOiBzdHJpbmcge1xyXG4gIGNvbnN0IHByZXYgPSBuZXcgTWFwKGZsYXR0ZW5Db25maWcoYmVmb3JlKSlcclxuICBjb25zdCBwYXJ0czogc3RyaW5nW10gPSBbXVxyXG4gIGZvciAoY29uc3QgW2tleSwgdmFsdWVdIG9mIGZsYXR0ZW5Db25maWcoYWZ0ZXIpKSB7XHJcbiAgICBjb25zdCBvbGRWYWx1ZSA9IHByZXYuZ2V0KGtleSlcclxuICAgIGlmIChvbGRWYWx1ZSA9PT0gdmFsdWUpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBsYWJlbCA9IENPTkZJR19MQUJFTFNba2V5XSA/PyBrZXlcclxuICAgIGlmIChrZXkgPT09ICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJykge1xyXG4gICAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogKFx1NURGMlx1NjUzOVx1NTJBOFx1RkYwQ1x1NEUwRFx1NjI1M1x1NTM3MClgKVxyXG4gICAgICBjb250aW51ZVxyXG4gICAgfVxyXG4gICAgcGFydHMucHVzaChgJHtsYWJlbH06ICR7Zm9ybWF0Q29uZmlnVmFsdWUob2xkVmFsdWUpfSBcdTIxOTIgJHtmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZSl9YClcclxuICB9XHJcbiAgcmV0dXJuIHBhcnRzLmpvaW4oJ1x1RkYxQicpXHJcbn1cclxuXHJcbi8qKiBjcmVhdGVDb250cm9sIFx1NzY4NFx1NTNFRlx1OTAwOVx1NEY5RFx1OEQ1Nlx1RkYxQVx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwQ1x1NTM1NVx1NkQ0Qlx1NEUwRFx1NEYyMFx1NzUyOFx1OUVEOFx1OEJBNFx1ODg0Q1x1NEUzQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIENvbnRyb2xEZXBzIHtcclxuICAvKiogXHU0RjFBXHU4QkREXHU1MTk5XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjA4YWNjZXNzLmpzb25cdUZGMDlcdUZGMUJcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdTMwMDJcclxuICAgKiAgY29udHJvbCBcdTUxNDhcdTRFOEUgc3RvcmUgcnVudGltZSBcdTUyMUJcdTVFRkFcdUZGMENcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTY1MzZcdTYwRjBcdTYwMjdcdTUzRDZcdTUwM0NcdTUxRkRcdTY1NzBcdUZGMENcdTUzRDZcdTRFMERcdTUyMzBcdUZGMDhcdTY3MkFcdTg4QzVcdTkxNERcdUZGMDlcdTY1RjZcdTYyOTVcdTkwMTJcdTk0RkVcdThERUZcdThCQjAgc2tpcFx1MzAwMiAqL1xyXG4gIGFjY2Vzcz86ICgpID0+IERlbGl2ZXJ5QWNjZXNzIHwgdW5kZWZpbmVkXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcclxuICogQHBhcmFtIGxvZ2dlciBcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMDhcdTUxODVcdTkwRThcdTYzMDlcdTUzM0FcdTU3REZcdTUzRDYgY29yZSAvIHNub3dsdW1hIFx1NEUyNFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZGVwcyBcdTUzRUZcdTkwMDlcdTRGOURcdThENTZcdUZGMDhcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjUgYWNjZXNzIFx1NzBFRFx1ODg2OFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCOUVcdTRGOEJcdUZGMENcdTcyQjZcdTYwMDFcdTUxNjhcdTkwRThcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVDb250cm9sKGxvZ2dlcjogTG9nZ2VyLCBkZXBzPzogQ29udHJvbERlcHMpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICAvLyBcdTU1MkZcdTRFMDBcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdUZGMUFQb2xpY3kgXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjBDXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjFCXHU4MUVBXHU2RDRCXHU0RTBFXHU1NDBFXHU3RUVEXHU2QTIxXHU1NzU3XHU5MEZEXHU4RDcwXHU4RkQ5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHUzMDAyXHJcbiAgLy8gYWNjZXNzIFx1NzBFRFx1ODg2OFx1NzUzMVx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwOGhvc3QudHMgXHU2M0E1IHJ1bnRpbWUuYWNjZXNzXHVGRjA5XHVGRjBDXHU2Q0ExXHU2Q0U4XHU1MTY1XHU2NUY2XHU2OEMwXHU2N0U1XHU4QkIwIHNraXBcdTMwMDJcclxuICBjb25zdCBkZWxpdmVyeSA9IGNyZWF0ZURlbGl2ZXJ5KHtcclxuICAgIGRhdGFEaXI6IGRhdGFEaXIoKSxcclxuICAgIGVuZHBvaW50OiAoKSA9PiBzbm93bHVtYUVuZHBvaW50KCksXHJcbiAgICBhY2Nlc3M6IGRlcHM/LmFjY2VzcyxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdkZWxpdmVyeScpLFxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IHNub3dsdW1hOiBTbm93THVtYU1hbmFnZXIgPSBjcmVhdGVTbm93THVtYU1hbmFnZXIoe1xyXG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcclxuICAgIHBhc3N3b3JkOiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZCxcclxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXHJcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU0RTNCXHU0RUJBXHU0RTBEXHU3NTI4XHU3QkExXHJcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgIH0sXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDgvc3RhdHVzIFx1NkJDRiAyIFx1NzlEMlx1NEYxQVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgICBwcm9iaW5nU25vd0x1bWEgPSB0cnVlXHJcbiAgICB0cnkge1xyXG4gICAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTY1RjZcdUZGMENcdTUxNDhcdTYyOEFcdTU5MzFcdTY1NDhcdTc2ODRcdTVCQzZcdTc4MDFcdTgxRUFcdTYxMDhcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTRGMUFcdTRFMDBcdTc2RjRcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgICAgaWYgKGNmZy5zbm93bHVtYS5kaXIpIGF3YWl0IHNub3dsdW1hLmhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcclxuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTMwMERcdUZGMUFcdTYzMDlcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTUyQTlcdTYyNEJcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTk2NTBcdTY1RjZcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvQXR0YWNoQm90KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFjZmcuYm90UVEpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgQVVUT19BVFRBQ0hfV0lORE9XXHJcbiAgICBmb3IgKDs7KSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXHJcbiAgICAgIGlmIChyZXN1bHQub2spIHJldHVyblxyXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXHJcbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGNvbnN0IGF1dG8gPSBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcclxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXHJcbiAgICB2b2lkIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcclxuICAgICAgc25vd2x1bWE6IHtcclxuICAgICAgICBkaXI6IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcclxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxyXG4gICAgICAgIHZlcnNpb246IGluc3QudmVyc2lvbixcclxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxyXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcclxuICAgICAgICB3c1VybDogYXV0by53c1VybCxcclxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXHJcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcclxuICAgICAgICBhdXRvU3RhcnQ6IGNmZy5zbm93bHVtYS5hdXRvU3RhcnQsXHJcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXHJcbiAgICAgICAgd2VidWk6IHtcclxuICAgICAgICAgIHVybDogc25vd2x1bWEud2VidWlVcmwsXHJcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcclxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcclxuICAgICAgICAgIGNvZGU6IHdlYnVpU3RhdGUuY29kZSxcclxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcclxuICAgICAgICB9LFxyXG4gICAgICAgIGF0dGFjaDogc25vd2x1bWEubGFzdEF0dGFjaCxcclxuICAgICAgfSxcclxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxyXG4gICAgICBkb3dubG9hZFBhZ2U6IERPV05MT0FEX1BBR0UsXHJcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTE2NVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdChwaWQpXHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RjFBXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NEUwMFx1NkIyMVx1OEQyNlx1NTNGN1x1RkYxQVx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NTIzN1x1NjVCMFx1RkYwQ1xyXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBsaXN0ID0gYXdhaXQgc25vd2x1bWEucHJvY2Vzc2VzKClcclxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdThGREJcdTdBMEIgJHtpdGVtLnBpZH0gXHU3Njg0XHU4RDI2XHU1M0Y3ICB1aW46ICR7aXRlbS51aW59YClcclxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgIHJldHVybiAoYXdhaXQgc25vd2x1bWEucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogdHJ1ZSxcclxuICAgICAgICBsaXN0OiByZWZyZXNoZWQsXHJcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMUFcdTUxNDhcdTc4NkVcdThCQTRcdTkxNERcdTdGNkVcdTU0OEMgU25vd0x1bWEgXHU5MEZEXHU1NzI4XHU0RjREXHVGRjBDXHU1MThEXHU4RDcwXHU3RURGXHU0RTAwXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0QxXHU5MDAxXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBib3QgPSBjZmcuYm90UVEudHJpbSgpXHJcbiAgICBjb25zdCBvd25lciA9IGNmZy51c2VyUVEudHJpbSgpXHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChib3QpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChvd25lcikpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmIChib3QgPT09IG93bmVyKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU1NDhDXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1NEUwRFx1ODBGRFx1NzZGOFx1NTQwQycgfVxyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NTE0OFx1NjI4QVx1NUI4M1x1NTQyRlx1NTJBOFx1OEQ3N1x1Njc2NScgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZGVsaXZlcnkuZGVsaXZlcih7XHJcbiAgICAgIHRhcmdldDogeyBraW5kOiAncHJpdmF0ZScsIHVzZXJJZDogb3duZXIgfSxcclxuICAgICAgdGV4dDogJ1x1MzAxMEx1bWEgXHU4MUVBXHU2RDRCXHUzMDExXHU2NTM2XHU1MjMwXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU4QkY0XHU2NjBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU3RUNGXHU4MEZEXHU2QjYzXHU1RTM4XHU1M0QxXHU2RDg4XHU2MDZGXHU0RTg2XHUzMDAyJyxcclxuICAgICAgb3JpZ2luOiAnc2VsZi10ZXN0JyxcclxuICAgICAgcmVhc29uOiAnXHU1NDExXHU1QkZDIC8gXHU4RkRFXHU2M0E1XHU5NzYyXHU2NzdGXHU3Njg0XHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGJyxcclxuICAgIH0pXHJcbiAgICBpZiAocmVzdWx0LnN0YXR1cyA9PT0gJ3NlbnQnKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUyMzBcdTdCQTFcdTc0MDZcdTU0NTggUVEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfVxyXG4gICAgfVxyXG4gICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU0RTI0XHU5ODc5XHU5MEZEXHU1QzNEXHU1MjlCXHU1MDVBXHU1QjhDXHVGRjA4XHU2MjE2XHU1OTMxXHU4RDI1XHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXHJcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcclxuICAgICAgfSkoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxyXG4gICAgfSxcclxuICAgIHN0YXR1cyxcclxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBjb25maWdGaWxlOiBjb25maWdGaWxlKCkgfVxyXG4gICAgfSxcclxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGNmZ1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXHJcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGxvZ3M6IGxvZ2dlci5yZWNlbnQobGltaXQpIH1cclxuICAgIH0sXHJcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIC8vIFx1NTE0OFx1NkUwNVx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1N0Y2RVx1NTQwRVx1OEZEOFx1NjYzRVx1NzkzQVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NzY3Qlx1NUY1NSB0b2tlblxyXG4gICAgICBzbm93bHVtYS5yZXNldCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NTIyMFx1OTY2NFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgbG9nZ2VyLmNsZWFyKClcclxuICAgICAgY2ZnID0gbG9hZENvbmZpZygpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgfSxcclxuICAgIGRlbGl2ZXJ5LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5MTREXHU3RjZFXHU4QkZCXHU1MTk5XHVGRjFBXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAxXHU3QzdCXHU1NzhCXHU2NTM2XHU3QTg0XHUzMDAxXHU1NDA4XHU1RTc2XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwRFx1NTA1QSB6b2RcdUZGMUFcdTVCNTdcdTZCQjVcdTVDMzFcdTkwQTNcdTRFNDhcdTUxRTBcdTRFMkFcdUZGMENcdTYyNEJcdTUxOTlcdTY1MzZcdTdBODRcdTUxRkRcdTY1NzBcdTVERjJcdTdFQ0ZcdTU5MUZcdTc1MjhcdUZGMENcdTRFNUZcdTkwN0ZcdTUxNERcdTVGMTVcdTUxNjVcdThGRDBcdTg4NENcdTY1RjZcdTRGOURcdThENTZcdTMwMDJcclxuLy8gXHU5MTREXHU3RjZFXHU4NDNEXHU1NzI4IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1OTAxQVx1OEZDNyAvbHVtYS9hcGkvY29uZmlnIFx1NjUzOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4vc3RvcmUuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3NkY4XHU1MTczXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFDb25maWcge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTUxRkFcdTY3NjVcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjFCXHU3QTdBID0gXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU5ODdBXHU2MjRCXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFCXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU3QUVGXHU1M0UzXHVGRjFBXHU4QzAzXHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwOTlcdTMwMDIgKi9cclxuICB3ZWJ1aVBvcnQ6IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTc1MjhcdTY3NjVcdTc2N0JcdTVGNTVcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdUZGMDhcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWJ1aVBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHU1MUZBXHU2NzY1XHVGRjBDXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4QkJFXHU3Njg0XHU1MjE5XHU2NjNFXHU3OTNBXHU0RTNBXHU3QTdBXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NTcyOCBTbm93THVtYSBcdTkxQ0NcdThCQTRcdTUxRkFcdThCRTVcdTZDRThcdTUxNjVcdTU0RUFcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU2NzQzXHU5NjUwXHU1MjI0XHU2NUFEXHU3NTI4XHVGRjBDXHU2M0QyXHU0RUY2XHU1M0VBXHU2NzBEXHU1MkExXHU4RkQ5XHU0RTJBXHU1M0Y3XHUzMDAyICovXHJcbiAgdXNlclFROiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU3NTI4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFCXHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b0F0dGFjaDogYm9vbGVhblxyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG59XHJcblxyXG4vKiogXHU5RUQ4XHU4QkE0XHU5MTREXHU3RjZFXHVGRjFBXHU1MTY4XHU5MEU4XHU0RTNBXHU3QTdBXHUzMDAyXHU3QTdBXHU3NkVFXHU1RjU1ID0gXHU2Q0ExXHU4OEM1IFNub3dMdW1hXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBERUZBVUxUX0NPTkZJRzogTHVtYUNvbmZpZyA9IHtcclxuICBib3RRUTogJycsXHJcbiAgdXNlclFROiAnJyxcclxuICBhdXRvQXR0YWNoOiBmYWxzZSxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVFMDNcdTVDMTRcdUZGMDhcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTc2ODQgdHJ1ZSAvIGZhbHNlIFx1NjI0RFx1N0I5N1x1NjU3MFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTY2MkZcdTVFMDNcdTVDMTRcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1RTAzXHU1QzE0XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc0Jvb2xlYW4odmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1NDA4XHU2Q0Q1XHU3QUVGXHU1M0UzXHU1M0Y3XHVGRjA4MVx1MjAxMzY1NTM1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdUZGMDhcdTY1NzBcdTVCNTdcdTYyMTZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzUG9ydCh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFyc2VkID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIocGFyc2VkKSAmJiBwYXJzZWQgPiAwICYmIHBhcnNlZCA8IDY1NTM2ID8gcGFyc2VkIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1OTE0RFx1N0Y2RVx1NUJGOVx1OEM2MVx1RkYwQ1x1N0YzQVx1NUI1N1x1NkJCNVx1NTg2Qlx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTc1MjhcdTRFOEVcdTMwMENcdThCRkJcdTY1ODdcdTRFRjZcdTMwMERcdTU0OENcdTMwMENcdThCRkJcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODQgSlNPTlx1MzAwRFx1NEUyNFx1NTkwNFx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVDb25maWcocmF3OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IGFzQm9vbGVhbihzbm93bHVtYS5hdXRvU3RhcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IGFzU3RyaW5nKHNyYy5ib3RRUSksXHJcbiAgICB1c2VyUVE6IGFzU3RyaW5nKHNyYy51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gYXNCb29sZWFuKHNyYy5hdXRvQXR0YWNoLCBERUZBVUxUX0NPTkZJRy5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBhc1N0cmluZyhzbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogYXNQb3J0KHNub3dsdW1hLndlYnVpUG9ydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogYXNTdHJpbmcoc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYXNCb29sZWFuKHNub3dsdW1hLnBhc3N3b3JkQXV0bywgREVGQVVMVF9DT05GSUcuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHU4OTg2XHU3NkQ2XHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHVGRjFBXHU1M0VBXHU4QkE0XHU1MUZBXHU3M0IwXHU0RTE0XHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1MTc2XHU0RjU5XHU0RkREXHU2MzAxXHU1MzlGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBiYXNlIFx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0Y2ggXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NUU3Nlx1NTQwRVx1NzY4NFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwOFx1NEUwRFx1NTE5OVx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG1lcmdlQ29uZmlnKGJhc2U6IEx1bWFDb25maWcsIHBhdGNoOiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHBhdGNoICYmIHR5cGVvZiBwYXRjaCA9PT0gJ29iamVjdCcgPyBwYXRjaCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpY2sgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrQm9vbGVhbiA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja1BvcnQgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIgPT4ge1xyXG4gICAgcmV0dXJuIGFzUG9ydChvYmpba2V5XSwgZmFsbGJhY2spXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IHBpY2tCb29sZWFuKHNub3dsdW1hLCAnYXV0b1N0YXJ0JywgYmFzZS5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICB1c2VyUVE6IHBpY2soc3JjLCAndXNlclFRJywgYmFzZS51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gcGlja0Jvb2xlYW4oc3JjLCAnYXV0b0F0dGFjaCcsIGJhc2UuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IHBpY2tQb3J0KHNub3dsdW1hLCAnd2VidWlQb3J0JywgYmFzZS5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBwaWNrKHNub3dsdW1hLCAnd2VidWlQYXNzd29yZCcsIGJhc2Uuc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogcGlja0Jvb2xlYW4oc25vd2x1bWEsICdwYXNzd29yZEF1dG8nLCBiYXNlLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYxQVx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NUI1N1x1NkJCNVx1NTc0Rlx1NEU4Nlx1OTBGRFx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBsb2FkQ29uZmlnKCk6IEx1bWFDb25maWcge1xyXG4gIHJldHVybiBub3JtYWxpemVDb25maWcocmVhZEpzb248dW5rbm93bj4oY29uZmlnRmlsZSgpLCBERUZBVUxUX0NPTkZJRykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTlcdTkxNERcdTdGNkVcdUZGMUFcdTUxNDhcdTY1MzZcdTdBODRcdTUxOERcdTg0M0RcdTc2RDhcdUZGMENcdTRGRERcdThCQzFcdTc4QzFcdTc2RDhcdTRFMEFcdTZDMzhcdThGRENcdTY2MkZcdTVCOENcdTY1NzRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIG5leHQgXHU1Rjg1XHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU1M0VGXHU0RUU1XHU2NjJGXHU0RUZCXHU2MTBGXHU3RUQzXHU2Nzg0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI5RVx1OTY0NVx1NTE5OVx1OEZEQlx1NTNCQlx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHNhdmVDb25maWcobmV4dDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IGNvbmZpZyA9IG5vcm1hbGl6ZUNvbmZpZyhuZXh0KVxyXG4gIHdyaXRlSnNvbihjb25maWdGaWxlKCksIGNvbmZpZylcclxuICByZXR1cm4gY29uZmlnXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjI5NVx1OTAxMlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1RkYwOFx1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OFx1N0IyQyAyIFx1NkI2NVx1RkYwOVxyXG4vL1xyXG4vLyBcdTYyNDBcdTY3MDlcdTVCRjlcdTU5MTZcdTUzRDFcdTkwMDFcdTkwRkRcdTVGQzVcdTk4N0JcdThENzBcdThGRDlcdTkxQ0NcdUZGMENcdTk4N0FcdTVFOEZcdTU2RkFcdTVCOUFcdUZGMUFcclxuLy8gICBcdTc2RUVcdTY4MDdcdTg5RTNcdTY3OTAgXHUyMTkyIFx1NEYxQVx1OEJERFx1NTE5OVx1Njc0M1x1OTY1MCBcdTIxOTIgbWFzdGVyU3dpdGNoIFx1MjE5MiBjYXBhYmlsaXRpZXMgXHUyMTkyIFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MCBcdTIxOTIgXHU5NjUwXHU5ODkxIFx1MjE5MiBcdTUzRDFcdTkwMDEgXHUyMTkyIFx1NUJBMVx1OEJBMVxyXG4vL1xyXG4vLyBcdTRFMjRcdTVDNDJcdTY3NDNcdTk2NTBcdTU3MjhcdThGRDlcdTkxQ0NcdTY1MzZcdTUzRTNcdUZGMENcdTUzRDZcdTRFQTRcdTk2QzZcdUZGMDhBTkRcdUZGMDlcdUZGMENcdThDMDFcdTkwRkRcdTUzRUFcdTgwRkRcdTYyRDJcdTMwMDFcdTRFMERcdTgwRkRcdThEOEFcdThGQzdcdTVCRjlcdTY1QjlcdTY1M0VcdTg4NENcdUZGMUFcclxuLy8gICAtIGFjY2Vzc1x1RkYwOGFjY2Vzcy5qc29uIFx1NzBFRFx1ODg2OFx1RkYwOVx1RkYxQVx1OEZEOVx1NEUyQVx1NEYxQVx1OEJERFx1NTFDNlx1NEUwRFx1NTFDNlx1NTE5OVx1RkYwQ1x1NjczQVx1NTY2OFx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1RkYwQ1x1NjRBNFx1OTUwMFx1NEUwQlx1NEUwMFx1Njc2MVx1NTM3M1x1NzUxRlx1NjU0OFx1RkYxQlxyXG4vLyAgIC0gcG9saWN5XHVGRjA4cG9saWN5Lmpzb24gXHU1MTY4XHU1QzQwXHU1OUZGXHU2MDAxXHVGRjA5XHVGRjFBXHU2NTc0XHU0RjUzXHU1MUM2XHU0RTBEXHU1MUM2XHUzMDAxXHU1M0QxXHU1OTFBXHU1RkVCXHVGRjBDXHU0RUJBXHU2MjRCXHU2NTM5XHUzMDAxXHU3MEVEXHU3NTFGXHU2NTQ4XHUzMDAyXHJcbi8vIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OTAxQVx1OTA1M1x1RkYxQWFjY2VzcyBcdTYwNTJcdTUzRUZcdTUxOTlcdUZGMDhcdTRFRTNcdTc4MDFcdTc3RURcdThERUZcdUZGMDlcdTMwMDFcdTk2NTBcdTk4OTFcdThDNDFcdTUxNERcdUZGMDhcdTRGRERcdTVFOTVcdTkwMUFcdTc3RTVcdTRFMERcdTg4QUJcdTZEMkFcdTZDREJcdTYyRDZcdTdEMkZcdUZGMDlcdUZGMENcclxuLy8gICBcdTRGNDZcdTYwM0JcdTVGMDBcdTUxNzMgLyBcdTgwRkRcdTUyOUJcdTY4QzBcdTY3RTVcdTcxNjdcdTYyRTZcdTIwMTRcdTIwMTRcdTkwQTNcdTY2MkZcdTRFQkFcdTgwODlcdTYwMjVcdTUwNUNcdTRFMEVcdTUxNjhcdTVDNDBcdTU5RkZcdTYwMDFcdTMwMDJcclxuLy9cclxuLy8gICAtIFBvbGljeSBcdTZCQ0ZcdTZCMjFcdTczQjBcdThCRkJcdUZGMDhzcmMvZGVsaXZlcnkvcG9saWN5LnRzXHVGRjA5XHVGRjBDXHU2NTM5XHU2NTg3XHU0RUY2XHU0RTBEXHU3NTI4XHU5MUNEXHU1NDJGXHVGRjFCXHJcbi8vICAgLSBcdTk2NTBcdTk4OTFcdTYzMDlcdTUyQThcdTRGNUNcdTUwNUFcdTUxODVcdTVCNThcdTZFRDFcdTUyQThcdTdBOTdcdTUzRTNcdUZGMDhcdTkxQ0RcdTU0MkZcdTZFMDVcdTk2RjZcdUZGMENcdTY3MkNcdTZCNjVcdTRFMERcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NTE5OSA8ZGF0YURpcj4vZGVsaXZlcnkuanNvbmxcdUZGMUFcdThDMDFcdTMwMDFcdTUzRDFcdTUyMzBcdTU0RUFcdTMwMDFcdTUxODVcdTVCQjlcdTMwMDFcdTZCQ0ZcdTkwNTNcdTY4QzBcdTY3RTVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUJcclxuLy8gICAtIFx1NjJBQlx1OTczMiAvIFx1NUJBMVx1NjI3OSAvIFx1NjU0Rlx1NjExRlx1NUI1N1x1NkJCNVx1N0I0OVx1NTQwRVx1N0VFRFx1N0VGNFx1NUVBNlx1NTIzMFx1NUJGOVx1NUU5NFx1NkI2NVx1OUFBNFx1NTE4RFx1NUY4MFx1OEZEOVx1Njc2MVx1N0JBMVx1OTA1M1x1OTFDQ1x1NjNEMlx1NjhDMFx1NjdFNVx1MzAwMlxyXG4vL1xyXG4vLyBcdTlFRDhcdThCQTRcdTRGMjBcdThGOTNcdTVDMzFcdTY2MkYgT25lQm90IEhUVFBcdUZGMDhjYWxsQWN0aW9uXHVGRjA5XHUzMDAyXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1IHNlbmQgXHU1MzczXHU1M0VGXHU2MzYyXHU2MjEwXHU1MDQ3XHU3RjUxXHU1MTczXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHsgY2FsbEFjdGlvbiwgZXJyb3JEZXRhaWwsIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcclxuaW1wb3J0IHsgY3JlYXRlUG9saWN5U3RvcmUgfSBmcm9tICcuL3BvbGljeS5qcydcclxuaW1wb3J0IHR5cGUgeyBQb2xpY3kgfSBmcm9tICcuL3BvbGljeS5qcydcclxuXHJcbi8qKiBcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdUZGMUFcdTc5QzFcdTgwNEFcdTY3RDBcdTRFQkFcdUZGMENcdTYyMTZcdTUzRDFcdTUyMzBcdTY3RDBcdTRFMkFcdTdGQTRcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgRGVsaXZlcnlUYXJnZXQgPSB7IGtpbmQ6ICdwcml2YXRlJzsgdXNlcklkOiBzdHJpbmcgfSB8IHsga2luZDogJ2dyb3VwJzsgZ3JvdXBJZDogc3RyaW5nIH1cclxuXHJcbi8qKiBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdTUxRkFcdTUzRTNcdUZGMUFBY2Nlc3NTdG9yZVx1RkYwOGNvcmUvc3RvcmUvYWNjZXNzLnRzXHVGRjA5XHU3RUQzXHU2Nzg0XHU0RTBBXHU1QzMxXHU2RUUxXHU4REIzXHU1QjgzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnlBY2Nlc3Mge1xyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhhY2Nlc3MuanNvbiBcdTcwRURcdTg4NjhcdUZGMUJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTIgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYwOVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIG93bmVyQ2hhdElkKCk6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2Mjk1XHU5MDEyXHU3RUQzXHU2NzlDXHVGRjFBc2VudCBcdTg4NjhcdTc5M0FcdTc3MUZcdTc2ODRcdTUzRDFcdTUxRkFcdTUzQkJcdTRFODZcdUZGMENcdTUxNzZcdTRGNTlcdTkwRkRcdTUzRUFcdTUxOTlcdTVCQTFcdThCQTFcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgRGVsaXZlcnlTdGF0dXMgPSAnc2VudCcgfCAnYmxvY2tlZCcgfCAncmF0ZS1saW1pdGVkJyB8ICdmYWlsZWQnXHJcblxyXG4vKiogXHU1MzU1XHU5MDUzXHU2OEMwXHU2N0U1XHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyc2tpcCBcdTg4NjhcdTc5M0FcdTUyNERcdTVFOEZcdTY4QzBcdTY3RTVcdTY3MkFcdTkwMUFcdThGQzdcdUZGMENcdThGRDlcdTRFMDBcdTkwNTNcdTZDQTFcdTY3MDlcdTYyNjdcdTg4NENcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeUNoZWNrIHtcclxuICAvKiogXHU2OEMwXHU2N0U1XHU1NDBEXHVGRjFBdGFyZ2V0IC8gbWFzdGVyU3dpdGNoIC8gY2FwYWJpbGl0eSAvIGVuZHBvaW50IC8gcmF0ZUxpbWl0IC8gc2VuZFx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTkwMUFcdThGQzcgLyBcdTU5MzFcdThEMjUgLyBcdTY3MkFcdTYyNjdcdTg4NENcdTMwMDIgKi9cclxuICBzdGF0dXM6ICdwYXNzJyB8ICdmYWlsJyB8ICdza2lwJ1xyXG4gIC8qKiBcdTdFRDlcdTVCQTFcdThCQTFcdTU0OENcdTYzOTJcdTk2OUNcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBkZXRhaWw6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QjIxXHU2Mjk1XHU5MDEyXHU4QkY3XHU2QzQyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnlSZXF1ZXN0IHtcclxuICAvKiogXHU1M0QxXHU1MjMwXHU1NEVBXHUzMDAyICovXHJcbiAgdGFyZ2V0OiBEZWxpdmVyeVRhcmdldFxyXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCNjNcdTY1ODdcdUZGMDhcdTdFQUZcdTY1ODdcdTY3MkNcdUZGMENhdXRvX2VzY2FwZVx1RkYwOVx1MzAwMiAqL1xyXG4gIHRleHQ6IHN0cmluZ1xyXG4gIC8qKiBcdThDMDFcdTUzRDFcdThENzdcdTc2ODRcdUZGMUFzZWxmLXRlc3QgLyBzZXNzaW9uIC8gYXV0b21hdGlvbiAvIHRhc2sgLyBvd25lclx1RkYwQ1x1NTE5OVx1OEZEQlx1NUJBMVx1OEJBMVx1NzY4NCB3aG9cdTMwMDIgKi9cclxuICBvcmlnaW46IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0FcdTRFQzBcdTRFNDhcdTUzRDFcdUZGMUFcdTUxOTlcdThGREJcdTVCQTFcdThCQTFcdTc2ODQgd2h5XHVGRjBDXHU5NzYyXHU2NzdGXHU0RTBFXHU2MzkyXHU5NjlDXHU3NTI4XHUzMDAyICovXHJcbiAgcmVhc29uPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFMDBcdTZCMjFcdTYyOTVcdTkwMTJcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeVJlc3VsdCB7XHJcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NTFGQVx1RkYwOFx1N0I0OVx1NEVGN1x1NEU4RSBzdGF0dXMgPT09ICdzZW50J1x1RkYwOVx1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1N0VEM1x1Njc5Q1x1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG4gIHN0YXR1czogRGVsaXZlcnlTdGF0dXNcclxuICAvKiogXHU5NzYyXHU1NDExXHU4QzAzXHU3NTI4XHU2NUI5XHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbiAgLyoqIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NCBPbmVCb3QgXHU1MkE4XHU0RjVDXHVGRjFCXHU3NkVFXHU2ODA3XHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBhY3Rpb246IHN0cmluZyB8IG51bGxcclxuICAvKiogXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU4MEZEXHU1MjlCXHVGRjFCXHU3NkVFXHU2ODA3XHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBjYXBhYmlsaXR5OiBzdHJpbmcgfCBudWxsXHJcbiAgLyoqIFx1ODhBQlx1NTRFQVx1OTA1M1x1Njc0M1x1OTY1MFx1OTVGOFx1NjJFNlx1NEUwQlx1RkYxQSd3cml0ZVBlcm0nID0gXHU0RjFBXHU4QkREXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFctMDJcdUZGMDlcdUZGMUJcdTY3MkFcdTg4QUJcdTk1RjhcdTYyRTZcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIGdhdGU6ICd3cml0ZVBlcm0nIHwgbnVsbFxyXG4gIC8qKiBcdTg4QUJcdTk1RjhcdTYyRTZcdTRFMEJcdTY1RjZcdTc2ODRcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdUZGMDhcdTdFRDNcdTY3ODRcdTUzMTZcdTYyRDJcdTdFRERcdTc2ODRcdTRFMDBcdTkwRThcdTUyMDZcdUZGMENcdTdGMTZcdTYzOTJcdTVDNDJcdTYzNkVcdTZCNjRcdTZDNDdcdTYyQTVcdTY2MkZcdTU0RUFcdTRFMkFcdTRGMUFcdThCRERcdTYyRDJcdTc2ODRcdUZGMDlcdUZGMUJcdTY3MkFcdTg4QUJcdTYyRTZcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIHRhcmdldDogRGVsaXZlcnlUYXJnZXQgfCBudWxsXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NUJBMVx1OEJBMVx1OEJCMFx1NUY1NSBpZFx1RkYwOGRlbGl2ZXJ5Lmpzb25sIFx1OTFDQ1x1NTNFRlx1NjdFNVx1RkYwOVx1MzAwMiAqL1xyXG4gIGF1ZGl0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTZCQ0ZcdTkwNTNcdTY4QzBcdTY3RTVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTY3MkFcdTYyNjdcdTg4NENcdTc2ODRcdTY4MDdcdThCQjAgc2tpcFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoZWNrczogRGVsaXZlcnlDaGVja1tdXHJcbiAgLyoqIFx1N0Y1MVx1NTE3MyByZXRjb2RlXHVGRjA4XHU2MkZGXHU1MjMwXHU1NENEXHU1RTk0XHU2NUY2XHU2NzA5XHVGRjA5XHUzMDAyICovXHJcbiAgcmV0Y29kZT86IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU2Mjk1XHU5MDEyXHU1QkExXHU4QkExXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnlBdWRpdEVudHJ5IHtcclxuICAvKiogXHU1QzFEXHU4QkQ1XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbiAgLyoqIFx1NUJBMVx1OEJBMSBpZFx1MzAwMiAqL1xyXG4gIGlkOiBzdHJpbmdcclxuICAvKiogXHU4QzAxXHU1M0QxXHU4RDc3XHU3Njg0XHVGRjA4XHU1QkY5XHU1RTk0IERlbGl2ZXJ5UmVxdWVzdC5vcmlnaW5cdUZGMDlcdTMwMDIgKi9cclxuICB3aG86IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0FcdTRFQzBcdTRFNDhcdTUzRDFcdUZGMDhcdTVCRjlcdTVFOTQgRGVsaXZlcnlSZXF1ZXN0LnJlYXNvblx1RkYwOVx1MzAwMiAqL1xyXG4gIHdoeTogc3RyaW5nXHJcbiAgLyoqIFx1NTNEMVx1NTIzMFx1NTRFQVx1MzAwMiAqL1xyXG4gIHRhcmdldDogRGVsaXZlcnlUYXJnZXRcclxuICAvKiogT25lQm90IFx1NTJBOFx1NEY1Q1x1RkYxQlx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgYWN0aW9uOiBzdHJpbmcgfCBudWxsXHJcbiAgLyoqIFx1ODBGRFx1NTI5Qlx1RkYxQlx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgY2FwYWJpbGl0eTogc3RyaW5nIHwgbnVsbFxyXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCNjNcdTY1ODdcdUZGMDhcdTg0M0RcdTc2RDhcdTUyNERcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjA5XHUzMDAyICovXHJcbiAgY29udGVudDogc3RyaW5nXHJcbiAgLyoqIFx1NkJDRlx1OTA1M1x1NjhDMFx1NjdFNVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gIGNoZWNrczogRGVsaXZlcnlDaGVja1tdXHJcbiAgLyoqIFx1NjcwMFx1N0VDOFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gIHJlc3VsdDogRGVsaXZlcnlTdGF0dXNcclxuICAvKiogXHU3RjUxXHU1MTczIHJldGNvZGVcdTMwMDIgKi9cclxuICByZXRjb2RlPzogbnVtYmVyXHJcbiAgLyoqIFx1N0Y1MVx1NTE3M1x1NTkzMVx1OEQyNVx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIGdhdGV3YXlNZXNzYWdlPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRGMjBcdThGOTNcdTUxRkRcdTY1NzBcdTdCN0VcdTU0MERcdUZGMUFcdTlFRDhcdThCQTRcdTY2MkYgY2FsbEFjdGlvblx1RkYwQ1x1NkQ0Qlx1OEJENVx1NTNFRlx1NkNFOFx1NTE2NVx1NTA0N1x1N0Y1MVx1NTE3M1x1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBEZWxpdmVyeVRyYW5zcG9ydCA9IChcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sXHJcbiAgdGltZW91dE1zOiBudW1iZXIsXHJcbikgPT4gUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj5cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUFwb2xpY3kuanNvbiBcdTRFMEUgZGVsaXZlcnkuanNvbmwgXHU5MEZEXHU2NTNFXHU4RkQ5XHU5MUNDXHUzMDAyICovXHJcbiAgZGF0YURpcjogc3RyaW5nXHJcbiAgLyoqIFx1NzNCMFx1OEJGQiBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU3QUVGXHU1M0UzXHU1NDBFXHU0RTBCXHU0RTAwXHU2NzYxXHU1MkE4XHU0RjVDXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NEYyMFx1OEY5M1x1NUI5RVx1NzNCMFx1RkYxQlx1OUVEOFx1OEJBNCBPbmVCb3QgSFRUUFx1MzAwMiAqL1xyXG4gIHNlbmQ/OiBEZWxpdmVyeVRyYW5zcG9ydFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU1MzU1XHU2QjIxXHU4QkY3XHU2QzQyXHU4RDg1XHU2NUY2XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUJcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdUZGMENcdTY0QTRcdTk1MDBcdTRFMEJcdTRFMDBcdTY3NjFcdTUzNzNcdTc1MUZcdTY1NDhcdTMwMDJcclxuICAgKiAgXHU0RTBEXHU2Q0U4XHU1MTY1XHU2NUY2XHU2NzJDXHU5MDUzXHU2OEMwXHU2N0U1XHU4QkIwIHNraXAgXHU1RTc2XHU2NTNFXHU4ODRDXHVGRjA4XHU1MzU1XHU2RDRCIC8gXHU5NjREXHU3RUE3XHU4REVGXHU1Rjg0XHU3NTI4XHVGRjFCXHU1QkJGXHU0RTNCXHU4OEM1XHU5MTREXHU2MDUyXHU2Q0U4XHU1MTY1XHVGRjA5XHUzMDAyICovXHJcbiAgYWNjZXNzPzogKCkgPT4gRGVsaXZlcnlBY2Nlc3MgfCB1bmRlZmluZWRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnkge1xyXG4gIC8qKiBcdTYyOTVcdTkwMTJcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMUJcdTRFMERcdTRGMUFcdTYyOUJcdTVGMDJcdTVFMzhcdUZGMENcdTU5MzFcdThEMjVcdTkwRkRcdTg0M0RcdTU3MjhcdThGRDRcdTU2REVcdTUwM0NcdTRFMEVcdTVCQTFcdThCQTFcdTkxQ0NcdTMwMDIgKi9cclxuICBkZWxpdmVyKHJlcXVlc3Q6IERlbGl2ZXJ5UmVxdWVzdCk6IFByb21pc2U8RGVsaXZlcnlSZXN1bHQ+XHJcbiAgLyoqIHBvbGljeS5qc29uIFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIHBvbGljeUZpbGU6IHN0cmluZ1xyXG4gIC8qKiBkZWxpdmVyeS5qc29ubCBcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBhdWRpdEZpbGU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2OEMwXHU2N0U1XHU5ODdBXHU1RThGXHVGRjFBXHU1QkExXHU4QkExXHU5MUNDXHU1NkZBXHU1QjlBXHU3Njg0XHU1QjU3XHU2QkI1XHU5ODdBXHU1RThGXHVGRjBDXHU2NUI5XHU0RkJGXHU0RUJBXHU4QkZCXHUzMDAyICovXHJcbmNvbnN0IENIRUNLX09SREVSID0gWyd0YXJnZXQnLCAnYWNjZXNzJywgJ21hc3RlclN3aXRjaCcsICdjYXBhYmlsaXR5JywgJ2VuZHBvaW50JywgJ3JhdGVMaW1pdCcsICdzZW5kJ10gYXMgY29uc3RcclxuXHJcbi8qKiBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdTc2RUVcdTY4MDdcdUZGMUFcdTUyQThcdTRGNUNcdTMwMDFcdTgwRkRcdTUyOUJcdTMwMDFcdTUzQzJcdTY1NzBcdTU0MERcdTRFMEVcdTY3MERcdTUyQTFcdTdBRUYgaWRcdTMwMDIgKi9cclxuaW50ZXJmYWNlIFJlc29sdmVkVGFyZ2V0IHtcclxuICAvKiogYWNjZXNzLmpzb24gXHU3NTI4XHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4Z3JvdXA6MTIzIC8gcHJpdmF0ZTo0NTZcdUZGMDlcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTc5QzFcdTgwNEEgdXNlcklkIC8gXHU3RkE0IGdyb3VwSWRcdTMwMDIgKi9cclxuICBpZDogbnVtYmVyXHJcbiAgLyoqIE9uZUJvdCBcdTUzQzJcdTY1NzBcdTU0MERcdTMwMDIgKi9cclxuICBpZEZpZWxkOiAndXNlcl9pZCcgfCAnZ3JvdXBfaWQnXHJcbiAgLyoqIE9uZUJvdCBcdTUyQThcdTRGNUNcdTU0MERcdTMwMDIgKi9cclxuICBhY3Rpb246ICdzZW5kX3ByaXZhdGVfbXNnJyB8ICdzZW5kX2dyb3VwX21zZydcclxuICAvKiogUG9saWN5IFx1ODBGRFx1NTI5Qlx1NTQwRFx1MzAwMiAqL1xyXG4gIGNhcGFiaWxpdHk6ICd1c2VyLmRtJyB8ICdncm91cC5wb3N0J1xyXG59XHJcblxyXG4vKiogXHU5NjUwXHU5ODkxXHU4OUM0XHU1MjE5XHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbmludGVyZmFjZSBSYXRlTGltaXQge1xyXG4gIC8qKiBcdTdBOTdcdTUzRTNcdTUxODVcdTY3MDBcdTU5MUFcdTUxRTBcdTY3NjFcdTMwMDIgKi9cclxuICBtYXg6IG51bWJlclxyXG4gIC8qKiBcdTdBOTdcdTUzRTNcdTk1N0ZcdTVFQTZcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHdpbmRvd01zOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjVGNlx1OTVGNFx1NTM1NVx1NEY0RCBcdTIxOTIgXHU2QkVCXHU3OUQyXHUzMDAyICovXHJcbmNvbnN0IFJBVEVfVU5JVFM6IFJlY29yZDxzdHJpbmcsIG51bWJlcj4gPSB7XHJcbiAgbWludXRlOiA2MF8wMDAsXHJcbiAgaG91cjogM182MDBfMDAwLFxyXG4gIGRheTogODZfNDAwXzAwMCxcclxuICBcdTUyMDZcdTk0OUY6IDYwXzAwMCxcclxuICBcdTVDMEZcdTY1RjY6IDNfNjAwXzAwMCxcclxuICBcdTU5Mjk6IDg2XzQwMF8wMDAsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdTg5RTNcdTY3OTBcdTYyMTAgT25lQm90IFx1NTJBOFx1NEY1Q1x1NEUwRVx1ODBGRFx1NTI5Qlx1RkYxQmlkIFx1NUZDNVx1OTg3Qlx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IFx1NjI5NVx1OTAxMlx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcmVzb2x2ZVRhcmdldCh0YXJnZXQ6IERlbGl2ZXJ5VGFyZ2V0KTogUmVzb2x2ZWRUYXJnZXQgfCBudWxsIHtcclxuICBjb25zdCByYXcgPSB0YXJnZXQua2luZCA9PT0gJ3ByaXZhdGUnID8gdGFyZ2V0LnVzZXJJZCA6IHRhcmdldC5ncm91cElkXHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhyYXcgPz8gJycpLnRyaW0oKVxyXG4gIGlmICghL15cXGR7MSwxMn0kLy50ZXN0KHRleHQpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGlkID0gTnVtYmVyKHRleHQpXHJcbiAgaWYgKCFOdW1iZXIuaXNTYWZlSW50ZWdlcihpZCkgfHwgaWQgPD0gMCkgcmV0dXJuIG51bGxcclxuICByZXR1cm4gdGFyZ2V0LmtpbmQgPT09ICdwcml2YXRlJ1xyXG4gICAgPyB7XHJcbiAgICAgICAgY2hhdElkOiBgcHJpdmF0ZToke2lkfWAsXHJcbiAgICAgICAgaWQsXHJcbiAgICAgICAgaWRGaWVsZDogJ3VzZXJfaWQnLFxyXG4gICAgICAgIGFjdGlvbjogJ3NlbmRfcHJpdmF0ZV9tc2cnLFxyXG4gICAgICAgIGNhcGFiaWxpdHk6ICd1c2VyLmRtJyxcclxuICAgICAgfVxyXG4gICAgOiB7IGNoYXRJZDogYGdyb3VwOiR7aWR9YCwgaWQsIGlkRmllbGQ6ICdncm91cF9pZCcsIGFjdGlvbjogJ3NlbmRfZ3JvdXBfbXNnJywgY2FwYWJpbGl0eTogJ2dyb3VwLnBvc3QnIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1ODlFM1x1Njc5MCBcIjMvaG91clwiIFx1OEZEOVx1N0M3Qlx1OTY1MFx1OTg5MVx1ODlDNFx1NTIxOVx1MzAwMlxyXG4gKiBAcGFyYW0gcnVsZSBcdTg5QzRcdTUyMTlcdTY1ODdcdTY3MkNcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHVGRjFCXHU2ODNDXHU1RjBGXHU0RTBEXHU4QkE0XHU4QkM2XHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBhcnNlUmF0ZVJ1bGUocnVsZTogc3RyaW5nKTogUmF0ZUxpbWl0IHwgbnVsbCB7XHJcbiAgY29uc3QgbWF0Y2ggPSAvXihcXGQrKVxccypcXC9cXHMqKFthLXpcXHU0ZTAwLVxcdTlmYTVdKykkL2kuZXhlYyhydWxlLnRyaW0oKSlcclxuICBpZiAoIW1hdGNoKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IG1heCA9IE51bWJlcihtYXRjaFsxXSA/PyAnJylcclxuICBjb25zdCB3aW5kb3dNcyA9IFJBVEVfVU5JVFNbKG1hdGNoWzJdID8/ICcnKS50b0xvd2VyQ2FzZSgpXVxyXG4gIGlmICghTnVtYmVyLmlzU2FmZUludGVnZXIobWF4KSB8fCBtYXggPD0gMCB8fCB3aW5kb3dNcyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gbnVsbFxyXG4gIHJldHVybiB7IG1heCwgd2luZG93TXMgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RUQ5XHU1QkExXHU4QkExXHU3NTI4XHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHU3NkVFXHU2ODA3XHU2M0NGXHU4RkYwXHUzMDAyXHJcbiAqIEBwYXJhbSB0YXJnZXQgXHU2Mjk1XHU5MDEyXHU3NkVFXHU2ODA3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUY2Mlx1NTk4Mlx1MzAwQ1x1NzlDMVx1ODA0QSAxMDAwMlx1MzAwRC9cdTMwMENcdTdGQTQgMTIzNDU2XHUzMDBEXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZXNjcmliZVRhcmdldCh0YXJnZXQ6IERlbGl2ZXJ5VGFyZ2V0KTogc3RyaW5nIHtcclxuICByZXR1cm4gdGFyZ2V0LmtpbmQgPT09ICdwcml2YXRlJyA/IGBcdTc5QzFcdTgwNEEgJHt0YXJnZXQudXNlcklkfWAgOiBgXHU3RkE0ICR7dGFyZ2V0Lmdyb3VwSWR9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBEZWxpdmVyeU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHVGRjFCcG9saWN5IC8gXHU5NjUwXHU5ODkxXHU3QTk3XHU1M0UzIC8gXHU1QkExXHU4QkExIGlkIFx1OTBGRFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZURlbGl2ZXJ5KG9wdGlvbnM6IERlbGl2ZXJ5T3B0aW9ucyk6IERlbGl2ZXJ5IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3Qgc2VuZCA9IG9wdGlvbnMuc2VuZCA/PyBjYWxsQWN0aW9uXHJcbiAgY29uc3QgdGltZW91dE1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy50aW1lb3V0TXMgPz8gNTAwMClcclxuICBjb25zdCBwb2xpY2llcyA9IGNyZWF0ZVBvbGljeVN0b3JlKHsgZGF0YURpcjogb3B0aW9ucy5kYXRhRGlyIH0pXHJcbiAgY29uc3QgYXVkaXRGaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdkZWxpdmVyeS5qc29ubCcpXHJcblxyXG4gIC8qKiBcdTYzMDlcdTUyQThcdTRGNUNcdTdFREZcdThCQTFcdTc2ODRcdTZFRDFcdTUyQThcdTdBOTdcdTUzRTNcdUZGMUFrZXkgXHU2NjJGIGNhcGFiaWxpdHlcdUZGMENcdTUwM0NcdTY2MkZcdTdBOTdcdTUzRTNcdTUxODVcdTc2ODRcdTYyOTVcdTkwMTJcdTY1RjZcdTUyM0JcdTMwMDIgKi9cclxuICBjb25zdCBidWNrZXRzID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlcltdPigpXHJcbiAgLyoqIFx1NUJBMVx1OEJBMSBpZCBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdUZGMUFcdTU0MENcdTRFMDBcdTZCRUJcdTc5RDJcdTUxODVcdTU5MUFcdTZCMjFcdTYyOTVcdTkwMTJcdTRFNUZcdTgwRkRcdTUzM0FcdTUyMDZcdTMwMDIgKi9cclxuICBsZXQgc2VxID0gMFxyXG5cclxuICAvKipcclxuICAgKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTVCQTFcdThCQTFcdUZGMUJcdTUxOTlcdTU5MzFcdThEMjVcdTUzRUFcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTYyOTVcdTkwMTJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKiBAcGFyYW0gZW50cnkgXHU1QjhDXHU2NTc0XHU1QkExXHU4QkExXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVjb3JkQXVkaXQoZW50cnk6IERlbGl2ZXJ5QXVkaXRFbnRyeSk6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgbWtkaXJTeW5jKG9wdGlvbnMuZGF0YURpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICAgICAgYXBwZW5kRmlsZVN5bmMoYXVkaXRGaWxlLCBgJHtyZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKX1cXG5gLCAndXRmOCcpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBsb2c/Lndhcm4oYFx1NjI5NVx1OTAxMlx1NUJBMVx1OEJBMVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTczQjBcdThCRkIgUG9saWN5IFx1NUU3Nlx1NTA1QVx1OTY1MFx1OTg5MVx1NjhDMFx1NjdFNVx1RkYwOFx1NTNFQVx1OEJGQlx1NEUwRFx1NTE5OVx1N0E5N1x1NTNFM1x1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjYXBhYmlsaXR5IFx1ODBGRFx1NTI5Qlx1NTQwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSBydWxlIFx1OTY1MFx1OTg5MVx1ODlDNFx1NTIxOVx1RkYxQlx1NkNBMVx1OTE0RFx1N0Y2RVx1NjVGNlx1NEYyMCB1bmRlZmluZWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYXQgXHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU5MDFBXHU4RkM3XHUzMDAxXHU4QkY0XHU2NjBFXHUzMDAxXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU4OUM0XHU1MjE5XHU0RTBFXHU3QTk3XHU1M0UzXHU1MTg1XHU1REYyXHU3NTI4XHU2QjIxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2hlY2tSYXRlKFxyXG4gICAgY2FwYWJpbGl0eTogc3RyaW5nLFxyXG4gICAgcnVsZTogc3RyaW5nIHwgdW5kZWZpbmVkLFxyXG4gICAgYXQ6IG51bWJlcixcclxuICApOiB7IG9rOiBib29sZWFuOyBkZXRhaWw6IHN0cmluZzsgbGltaXQ6IFJhdGVMaW1pdCB8IG51bGw7IGhpdHM6IG51bWJlcltdIH0ge1xyXG4gICAgaWYgKHJ1bGUgPT09IHVuZGVmaW5lZCkgcmV0dXJuIHsgb2s6IHRydWUsIGRldGFpbDogJ1x1NjcyQVx1OTE0RFx1N0Y2RVx1OTY1MFx1OTg5MScsIGxpbWl0OiBudWxsLCBoaXRzOiBbXSB9XHJcbiAgICBjb25zdCBsaW1pdCA9IHBhcnNlUmF0ZVJ1bGUocnVsZSlcclxuICAgIGlmIChsaW1pdCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IHRydWUsIGRldGFpbDogYFx1ODlDNFx1NTIxOVx1NjVFMFx1NjU0OFx1RkYxQSR7cnVsZX1cdUZGMENcdTY3MkFcdTk2NTBcdTk4OTFgLCBsaW1pdDogbnVsbCwgaGl0czogW10gfVxyXG4gICAgY29uc3QgaGl0cyA9IChidWNrZXRzLmdldChjYXBhYmlsaXR5KSA/PyBbXSkuZmlsdGVyKCh0aW1lKSA9PiBhdCAtIHRpbWUgPCBsaW1pdC53aW5kb3dNcylcclxuICAgIGJ1Y2tldHMuc2V0KGNhcGFiaWxpdHksIGhpdHMpXHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBvazogaGl0cy5sZW5ndGggPCBsaW1pdC5tYXgsXHJcbiAgICAgIGRldGFpbDogYFx1NURGMlx1NzUyOCAke2hpdHMubGVuZ3RofS8ke2xpbWl0Lm1heH1cdUZGMDgke3J1bGV9XHVGRjA5YCxcclxuICAgICAgbGltaXQsXHJcbiAgICAgIGhpdHMsXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOTVcdTkwMTJcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMUFcdTYyNDBcdTY3MDlcdTY4QzBcdTY3RTVcdTMwMDFcdTUzRDFcdTkwMDFcdTRFMEVcdTVCQTFcdThCQTFcdTkwRkRcdTU3MjhcdThGRDlcdTkxQ0NcdTY1MzZcdTUzRTNcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxdWVzdCBcdTYyOTVcdTkwMTJcdThCRjdcdTZDNDJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYyOTVcdTkwMTJcdTdFRDNcdTY3OUNcdUZGMDhcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBkZWxpdmVyKHJlcXVlc3Q6IERlbGl2ZXJ5UmVxdWVzdCk6IFByb21pc2U8RGVsaXZlcnlSZXN1bHQ+IHtcclxuICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgIHNlcSArPSAxXHJcbiAgICBjb25zdCBhdWRpdElkID0gYGRsdl8ke2F0fV8ke3NlcX1gXHJcbiAgICBjb25zdCBjaGVja3MgPSBuZXcgTWFwPHN0cmluZywgRGVsaXZlcnlDaGVjaz4oKVxyXG4gICAgbGV0IGFjdGlvbjogc3RyaW5nIHwgbnVsbCA9IG51bGxcclxuICAgIGxldCBjYXBhYmlsaXR5OiBzdHJpbmcgfCBudWxsID0gbnVsbFxyXG4gICAgLyoqIFx1ODhBQlx1NTRFQVx1OTA1M1x1Njc0M1x1OTY1MFx1OTVGOFx1NjJFNlx1NEUwQlx1RkYwOFx1NUY1M1x1NTI0RFx1NTNFQVx1NjcwOSB3cml0ZVBlcm1cdUZGMDlcdUZGMUJcdTY3MkFcdTg4QUJcdTk1RjhcdTYyRTZcdTY1RjZcdTRGRERcdTYzMDEgbnVsbFx1MzAwMiAqL1xyXG4gICAgbGV0IGdhdGU6ICd3cml0ZVBlcm0nIHwgbnVsbCA9IG51bGxcclxuICAgIC8qKiBcdTg4QUJcdTk1RjhcdTYyRTZcdTRFMEJcdTY1RjZcdTc2ODRcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdUZGMUJcdTY3MkFcdTg4QUJcdTYyRTZcdTY1RjZcdTRGRERcdTYzMDEgbnVsbFx1MzAwMiAqL1xyXG4gICAgbGV0IGdhdGVkVGFyZ2V0OiBEZWxpdmVyeVRhcmdldCB8IG51bGwgPSBudWxsXHJcblxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThCQjBcdTRFMDBcdTkwNTNcdTY4QzBcdTY3RTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSBuYW1lIFx1NjhDMFx1NjdFNVx1NTQwRFx1MzAwMlxyXG4gICAgICogQHBhcmFtIHN0YXR1cyBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEBwYXJhbSBkZXRhaWwgXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgbWFyayA9IChuYW1lOiBzdHJpbmcsIHN0YXR1czogRGVsaXZlcnlDaGVja1snc3RhdHVzJ10sIGRldGFpbDogc3RyaW5nKTogdm9pZCA9PiB7XHJcbiAgICAgIGNoZWNrcy5zZXQobmFtZSwgeyBuYW1lLCBzdGF0dXMsIGRldGFpbCB9KVxyXG4gICAgfVxyXG5cclxuICAgIC8qKlxyXG4gICAgICogXHU2NTM2XHU1QzNFXHVGRjFBXHU4ODY1XHU5RjUwXHU2NzJBXHU2MjY3XHU4ODRDXHU3Njg0XHU2OEMwXHU2N0U1IFx1MjE5MiBcdTUxOTlcdTVCQTFcdThCQTEgXHUyMTkyIFx1OEJCMFx1NjVFNVx1NUZENyBcdTIxOTIgXHU4RkQ0XHU1NkRFXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gc3RhdHVzIFx1N0VEM1x1Njc5Q1x1NTIwNlx1N0M3Qlx1MzAwMlxyXG4gICAgICogQHBhcmFtIG1lc3NhZ2UgXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gZXh0cmEgXHU3RjUxXHU1MTczXHU5NjQ0XHU1MkEwXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTYyOTVcdTkwMTJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgZmluaXNoID0gKFxyXG4gICAgICBzdGF0dXM6IERlbGl2ZXJ5U3RhdHVzLFxyXG4gICAgICBtZXNzYWdlOiBzdHJpbmcsXHJcbiAgICAgIGV4dHJhOiB7IHJldGNvZGU/OiBudW1iZXI7IGdhdGV3YXlNZXNzYWdlPzogc3RyaW5nIH0gPSB7fSxcclxuICAgICk6IERlbGl2ZXJ5UmVzdWx0ID0+IHtcclxuICAgICAgY29uc3QgbGlzdCA9IENIRUNLX09SREVSLm1hcChcclxuICAgICAgICAobmFtZSk6IERlbGl2ZXJ5Q2hlY2sgPT4gY2hlY2tzLmdldChuYW1lKSA/PyB7IG5hbWUsIHN0YXR1czogJ3NraXAnLCBkZXRhaWw6ICdcdTY3MkFcdTYyNjdcdTg4NENcdUZGMDhcdTUyNERcdTVFOEZcdTY3MkFcdTkwMUFcdThGQzdcdUZGMDknIH0sXHJcbiAgICAgIClcclxuICAgICAgY29uc3QgZW50cnk6IERlbGl2ZXJ5QXVkaXRFbnRyeSA9IHtcclxuICAgICAgICBhdCxcclxuICAgICAgICBpZDogYXVkaXRJZCxcclxuICAgICAgICB3aG86IHJlcXVlc3Qub3JpZ2luLFxyXG4gICAgICAgIHdoeTogcmVxdWVzdC5yZWFzb24gPz8gJycsXHJcbiAgICAgICAgdGFyZ2V0OiByZXF1ZXN0LnRhcmdldCxcclxuICAgICAgICBhY3Rpb24sXHJcbiAgICAgICAgY2FwYWJpbGl0eSxcclxuICAgICAgICBjb250ZW50OiByZXF1ZXN0LnRleHQsXHJcbiAgICAgICAgY2hlY2tzOiBsaXN0LFxyXG4gICAgICAgIHJlc3VsdDogc3RhdHVzLFxyXG4gICAgICAgIC4uLmV4dHJhLFxyXG4gICAgICB9XHJcbiAgICAgIHJlY29yZEF1ZGl0KGVudHJ5KVxyXG4gICAgICBpZiAoc3RhdHVzID09PSAnc2VudCcpIGxvZz8uaW5mbyhgXHU2Mjk1XHU5MDEyXHU2MjEwXHU1MjlGXHVGRjFBJHtyZXF1ZXN0Lm9yaWdpbn0gXHUyMTkyICR7ZGVzY3JpYmVUYXJnZXQocmVxdWVzdC50YXJnZXQpfWApXHJcbiAgICAgIGVsc2UgbG9nPy53YXJuKGBcdTYyOTVcdTkwMTJcdTY3MkFcdTUzRDFcdTUxRkFcdUZGMDgke3N0YXR1c31cdUZGMDlcdUZGMUEke2Rlc2NyaWJlVGFyZ2V0KHJlcXVlc3QudGFyZ2V0KX1cdUZGMUIke21lc3NhZ2V9YClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogc3RhdHVzID09PSAnc2VudCcsXHJcbiAgICAgICAgc3RhdHVzLFxyXG4gICAgICAgIG1lc3NhZ2UsXHJcbiAgICAgICAgYWN0aW9uLFxyXG4gICAgICAgIGNhcGFiaWxpdHksXHJcbiAgICAgICAgZ2F0ZSxcclxuICAgICAgICB0YXJnZXQ6IGdhdGVkVGFyZ2V0LFxyXG4gICAgICAgIGF1ZGl0SWQsXHJcbiAgICAgICAgY2hlY2tzOiBsaXN0LFxyXG4gICAgICAgIC4uLihleHRyYS5yZXRjb2RlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgcmV0Y29kZTogZXh0cmEucmV0Y29kZSB9KSxcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIGNvbnN0IHJlc29sdmVkID0gcmVzb2x2ZVRhcmdldChyZXF1ZXN0LnRhcmdldClcclxuICAgIGlmIChyZXNvbHZlZCA9PT0gbnVsbCkge1xyXG4gICAgICBtYXJrKCd0YXJnZXQnLCAnZmFpbCcsIGBcdTc2RUVcdTY4MDdcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2Rlc2NyaWJlVGFyZ2V0KHJlcXVlc3QudGFyZ2V0KX1gKVxyXG4gICAgICByZXR1cm4gZmluaXNoKCdibG9ja2VkJywgJ1x1NjI5NVx1OTAxMlx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1RkYxQVFRIFx1NTNGNyAvIFx1N0ZBNFx1NTNGN1x1ODk4MVx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MCcpXHJcbiAgICB9XHJcbiAgICBhY3Rpb24gPSByZXNvbHZlZC5hY3Rpb25cclxuICAgIGNhcGFiaWxpdHkgPSByZXNvbHZlZC5jYXBhYmlsaXR5XHJcbiAgICBtYXJrKCd0YXJnZXQnLCAncGFzcycsIGRlc2NyaWJlVGFyZ2V0KHJlcXVlc3QudGFyZ2V0KSlcclxuXHJcbiAgICAvLyBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhhY2Nlc3MuanNvbiBcdTcwRURcdTg4NjhcdUZGMDlcdUZGMUFcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdUZGMENcdTY0QTRcdTk1MDBcdTRFMEJcdTRFMDBcdTY3NjFcdTUzNzNcdTc1MUZcdTY1NDhcdTMwMDJcclxuICAgIC8vIFx1NjJEMlx1N0VERFx1OEQ3MFx1N0VEM1x1Njc4NFx1NTMxNiBnYXRlXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFctMDJcdUZGMDlcdUZGMUF7Z2F0ZTpcIndyaXRlUGVybVwiLCB0YXJnZXR9IFx1OEZENFx1NTZERVx1N0YxNlx1NjM5Mlx1NUM0Mlx1RkYwQ1xyXG4gICAgLy8gXHU0RTBEXHU2NjJGXHU2MjlCXHU1RjAyXHU1RTM4XHUzMDAxXHU0RTBEXHU2NjJGXHU5NzU5XHU5RUQ4XHU1NDFFXHUyMDE0XHUyMDE0VGFzayBcdTYzNkVcdTZCNjRcdTZDNDdcdTYyQTVcdTMwMENcdThGRDlcdTRFMkFcdTdGQTRcdTczQjBcdTU3MjhcdTRFMERcdTUxNDFcdThCQjhcdTYyMTFcdThCRjRcdThCRERcdTMwMERcclxuICAgIGNvbnN0IGFjY2VzcyA9IG9wdGlvbnMuYWNjZXNzPy4oKVxyXG4gICAgY29uc3QgaXNPd25lciA9IGFjY2VzcyAhPT0gdW5kZWZpbmVkICYmIGFjY2Vzcy5vd25lckNoYXRJZCgpID09PSByZXNvbHZlZC5jaGF0SWRcclxuICAgIGlmIChhY2Nlc3MgPT09IHVuZGVmaW5lZCkge1xyXG4gICAgICBtYXJrKCdhY2Nlc3MnLCAnc2tpcCcsICdcdTY3MkFcdTYzQTVcdTUxNjVcdTY3NDNcdTk2NTBcdTg4NjhcdUZGMDhcdTUzNTVcdTZENEIgLyBcdTk2NERcdTdFQTdcdThERUZcdTVGODRcdUZGMDknKVxyXG4gICAgfSBlbHNlIGlmICghYWNjZXNzLmNhbldyaXRlKHJlc29sdmVkLmNoYXRJZCkpIHtcclxuICAgICAgbWFyaygnYWNjZXNzJywgJ2ZhaWwnLCBgJHtyZXNvbHZlZC5jaGF0SWR9IFx1NjVFMFx1NTE5OVx1Njc0M1x1OTY1MGApXHJcbiAgICAgIGdhdGUgPSAnd3JpdGVQZXJtJ1xyXG4gICAgICBnYXRlZFRhcmdldCA9IHJlcXVlc3QudGFyZ2V0XHJcbiAgICAgIHJldHVybiBmaW5pc2goJ2Jsb2NrZWQnLCBgXHU0RjFBXHU4QkREXHU2NzJBXHU2Mzg4XHU2NzQzXHU1MTk5XHU1MTY1XHVGRjFBJHtyZXNvbHZlZC5jaGF0SWR9YClcclxuICAgIH0gZWxzZSB7XHJcbiAgICAgIG1hcmsoJ2FjY2VzcycsICdwYXNzJywgaXNPd25lciA/IGAke3Jlc29sdmVkLmNoYXRJZH1cdUZGMDhcdTRFM0JcdTRFQkFcdTkwMUFcdTkwNTNcdUZGMENcdTYwNTJcdTUzRUZcdTUxOTlcdUZGMDlgIDogcmVzb2x2ZWQuY2hhdElkKVxyXG4gICAgfVxyXG5cclxuICAgIC8vIFx1NkJDRlx1NkIyMVx1NjI5NVx1OTAxMlx1NzNCMFx1OEJGQiBQb2xpY3lcdUZGMUFcdTY1MzlcdTY1ODdcdTRFRjZcdTU0MEVcdTRFMEJcdTRFMDBcdTY3NjFcdTUyQThcdTRGNUNcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcclxuICAgIGNvbnN0IHBvbGljeTogUG9saWN5ID0gcG9saWNpZXMuY3VycmVudCgpXHJcbiAgICBpZiAoIXBvbGljeS5tYXN0ZXJTd2l0Y2gpIHtcclxuICAgICAgbWFyaygnbWFzdGVyU3dpdGNoJywgJ2ZhaWwnLCAnXHU2MDNCXHU1RjAwXHU1MTczXHU1MTczXHU5NUVEJylcclxuICAgICAgcmV0dXJuIGZpbmlzaCgnYmxvY2tlZCcsICdcdTYwM0JcdTVGMDBcdTUxNzNcdTUxNzNcdTk1RURcdUZGMUFcdTY3MkNcdTZCMjFcdTUzRUFcdTUxOTlcdTVCQTFcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTUzRDFcdTUxRkEnKVxyXG4gICAgfVxyXG4gICAgbWFyaygnbWFzdGVyU3dpdGNoJywgJ3Bhc3MnLCAnXHU1RjAwXHU1NDJGJylcclxuXHJcbiAgICBpZiAoIXBvbGljeS5jYXBhYmlsaXRpZXMuaW5jbHVkZXMoY2FwYWJpbGl0eSkpIHtcclxuICAgICAgbWFyaygnY2FwYWJpbGl0eScsICdmYWlsJywgYFx1N0YzQVx1NUMxMSAke2NhcGFiaWxpdHl9YClcclxuICAgICAgcmV0dXJuIGZpbmlzaCgnYmxvY2tlZCcsIGBcdTdGM0FcdTVDMTFcdTYyOTVcdTkwMTJcdTgwRkRcdTUyOUJcdUZGMUEke2NhcGFiaWxpdHl9YClcclxuICAgIH1cclxuICAgIG1hcmsoJ2NhcGFiaWxpdHknLCAncGFzcycsIGNhcGFiaWxpdHkpXHJcblxyXG4gICAgY29uc3QgZW5kcG9pbnQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCkge1xyXG4gICAgICBtYXJrKCdlbmRwb2ludCcsICdmYWlsJywgJ1x1NkNBMVx1NjcwOSBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDAnKVxyXG4gICAgICByZXR1cm4gZmluaXNoKCdmYWlsZWQnLCAnU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU4QkZCXHU1MjMwIE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTdFRDlcdTVCODNcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnKVxyXG4gICAgfVxyXG4gICAgbWFyaygnZW5kcG9pbnQnLCAncGFzcycsIGVuZHBvaW50Lmh0dHBVcmwpXHJcblxyXG4gICAgaWYgKGlzT3duZXIpIHtcclxuICAgICAgLy8gXHU0RkREXHU1RTk1XHU5MDFBXHU5MDUzXHU0RTBEXHU1M0Q3XHU5NjUwXHU5ODkxXHU2MkQ2XHU3RDJGXHVGRjFBXHU5ODlEXHU1RUE2XHU4OEFCXHU2N0QwXHU1OTA0IGJ1ZyBcdTZEMkFcdTZDREJcdTgwMTdcdTUxNDlcdTY1RjZcdUZGMENcdTcxOTRcdTY1QUQgLyBcdTVCQTFcdTYyNzlcdTkwMUFcdTc3RTVcdTRFQ0RcdTg5ODFcdTgwRkRcdTUyMzBcdTRFM0JcdTRFQkFcdTYyNEJcdTkxQ0NcclxuICAgICAgbWFyaygncmF0ZUxpbWl0JywgJ3Bhc3MnLCAnXHU0RTNCXHU0RUJBXHU5MDFBXHU5MDUzXHU1MTREXHU5NjUwXHU5ODkxJylcclxuICAgIH0gZWxzZSB7XHJcbiAgICAgIGNvbnN0IHJhdGUgPSBjaGVja1JhdGUoY2FwYWJpbGl0eSwgcG9saWN5LnJhdGVMaW1pdFtjYXBhYmlsaXR5XSwgYXQpXHJcbiAgICAgIGlmICghcmF0ZS5vaykge1xyXG4gICAgICAgIG1hcmsoJ3JhdGVMaW1pdCcsICdmYWlsJywgcmF0ZS5kZXRhaWwpXHJcbiAgICAgICAgcmV0dXJuIGZpbmlzaCgncmF0ZS1saW1pdGVkJywgYFx1ODlFNlx1NTNEMVx1OTY1MFx1OTg5MVx1RkYxQSR7Y2FwYWJpbGl0eX0gJHtwb2xpY3kucmF0ZUxpbWl0W2NhcGFiaWxpdHldID8/ICcnfVx1RkYxQlx1NjcyQ1x1NkIyMVx1NTNFQVx1NTE5OVx1NUJBMVx1OEJBMWApXHJcbiAgICAgIH1cclxuICAgICAgbWFyaygncmF0ZUxpbWl0JywgJ3Bhc3MnLCByYXRlLmRldGFpbClcclxuICAgICAgaWYgKHJhdGUubGltaXQgIT09IG51bGwpIGJ1Y2tldHMuc2V0KGNhcGFiaWxpdHksIFsuLi5yYXRlLmhpdHMsIGF0XSlcclxuICAgIH1cclxuXHJcbiAgICBjb25zdCBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHtcclxuICAgICAgW3Jlc29sdmVkLmlkRmllbGRdOiByZXNvbHZlZC5pZCxcclxuICAgICAgbWVzc2FnZTogcmVxdWVzdC50ZXh0LFxyXG4gICAgICBhdXRvX2VzY2FwZTogdHJ1ZSxcclxuICAgIH1cclxuICAgIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgdHJ5IHtcclxuICAgICAganNvbiA9IGF3YWl0IHNlbmQoZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgdGltZW91dE1zKVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgY29uc3QgZGV0YWlsID0gZXJyb3JEZXRhaWwoZXJyb3IpXHJcbiAgICAgIG1hcmsoJ3NlbmQnLCAnZmFpbCcsIGRldGFpbClcclxuICAgICAgbG9nPy53YXJuKGBcdTYyOTVcdTkwMTJcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2RldGFpbH1gKVxyXG4gICAgICByZXR1cm4gZmluaXNoKCdmYWlsZWQnLCBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICB9XHJcblxyXG4gICAgY29uc3Qgb2sgPSBqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDBcclxuICAgIGNvbnN0IHJldGNvZGUgPSB0eXBlb2YganNvbi5yZXRjb2RlID09PSAnbnVtYmVyJyA/IGpzb24ucmV0Y29kZSA6IHVuZGVmaW5lZFxyXG4gICAgaWYgKCFvaykge1xyXG4gICAgICBjb25zdCByZWFzb24gPSBmYWlsVGV4dChqc29uKVxyXG4gICAgICBtYXJrKCdzZW5kJywgJ2ZhaWwnLCBgcmV0Y29kZT0ke1N0cmluZyhqc29uLnJldGNvZGUgPz8gJycpfSAke3JlYXNvbn1gKVxyXG4gICAgICByZXR1cm4gZmluaXNoKCdmYWlsZWQnLCBgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHtyZWFzb259YCwge1xyXG4gICAgICAgIC4uLihyZXRjb2RlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgcmV0Y29kZSB9KSxcclxuICAgICAgICBnYXRld2F5TWVzc2FnZTogcmVhc29uLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgbWFyaygnc2VuZCcsICdwYXNzJywgcmV0Y29kZSA9PT0gdW5kZWZpbmVkID8gJ1x1N0Y1MVx1NTE3M1x1NURGMlx1NjNBNVx1NTNENycgOiBgcmV0Y29kZT0ke3JldGNvZGV9YClcclxuICAgIHJldHVybiBmaW5pc2goJ3NlbnQnLCAnXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MUZBJywgcmV0Y29kZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHJldGNvZGUgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7IGRlbGl2ZXIsIHBvbGljeUZpbGU6IHBvbGljaWVzLmZpbGUsIGF1ZGl0RmlsZSB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCB2MTEgSFRUUCBcdTUyQThcdTRGNUNcdUZGMUFcdTc2RjRcdThGREUgU25vd0x1bWEgXHU3Njg0IEhUVFAgXHU2M0E1XHU1M0UzXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXHJcbi8vXHJcbi8vIFx1OEZEOVx1OTFDQ1x1NEUwRFx1NUVGQSBXZWJTb2NrZXQgXHU4RkRFXHU2M0E1XHVGRjA4XHU0RThCXHU0RUY2XHU4QkEyXHU5NjA1XHU4RkQ4XHU2Q0ExXHU5MUNEXHU1MTk5XHVGRjA5XHVGRjBDXHU1M0VBXHU1MDVBXHUzMDBDXHU4QzAzXHU0RTAwXHU2QjIxXHU1MkE4XHU0RjVDXHUzMDAxXHU3NzBCXHU4RkQ0XHU1NkRFXHU1MDNDXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RUY2XHU0RThCXHUzMDAyXHJcbi8vIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlbiBcdTY3NjVcdTgxRUEgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU4OUMxIHNub3dsdW1hL2RldGVjdC50cyBcdTc2ODQgcmVhZE9uZUJvdEVuZHBvaW50XHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKlxyXG4gKiBcdThDMDNcdTRFMDBcdTZCMjEgT25lQm90IEhUVFAgXHU1MkE4XHU0RjVDXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVGQzVcdTk4N0JcdTY3MDkgaHR0cFVybFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBzZW5kX3ByaXZhdGVfbXNnXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXlsb2FkIFx1NTJBOFx1NEY1Q1x1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODQgSlNPTlx1RkYxQlx1OEZERVx1NEUwRFx1NEUwQSAvIFx1NEUwRFx1NjYyRiBKU09OIFx1NjVGNlx1NjI5Qlx1OTUxOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGNhbGxBY3Rpb24oXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGFjdGlvbjogc3RyaW5nLFxyXG4gIHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LFxyXG4gIHRpbWVvdXRNczogbnVtYmVyLFxyXG4pOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XHJcbiAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS8ke2FjdGlvbn1gLCB7XHJcbiAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgIGhlYWRlcnMsXHJcbiAgICBib2R5OiBKU09OLnN0cmluZ2lmeShwYXlsb2FkKSxcclxuICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCh0aW1lb3V0TXMpLFxyXG4gIH0pXHJcbiAgY29uc3QgdGV4dCA9IGF3YWl0IHJlc3BvbnNlLnRleHQoKVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBqc29uID0gSlNPTi5wYXJzZSh0ZXh0KSBhcyB1bmtub3duXHJcbiAgICByZXR1cm4ganNvbiAmJiB0eXBlb2YganNvbiA9PT0gJ29iamVjdCcgPyAoanNvbiBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfVx1RkYxQVx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OYClcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdUZGMDhcdTU5MzFcdThEMjVcdTY1RjZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NUI1N1x1RkYxQlx1N0Y1MVx1NTE3M1x1NkNBMVx1N0VEOVx1NUMzMVx1NzUyOFx1OTAxQVx1NzUyOFx1NjNBQVx1OEY5RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGZhaWxUZXh0KGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogc3RyaW5nIHtcclxuICBjb25zdCBtZXNzYWdlID0gdHlwZW9mIGpzb24ubWVzc2FnZSA9PT0gJ3N0cmluZycgPyBqc29uLm1lc3NhZ2UgOiAnJ1xyXG4gIGNvbnN0IHdvcmRpbmcgPSB0eXBlb2YganNvbi53b3JkaW5nID09PSAnc3RyaW5nJyA/IGpzb24ud29yZGluZyA6ICcnXHJcbiAgcmV0dXJuIG1lc3NhZ2UgfHwgd29yZGluZyB8fCAnXHU3RjUxXHU1MTczXHU2Q0ExXHU2NzA5XHU4QkY0XHU2NjBFXHU1MzlGXHU1NkUwJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU1M0VGXHU4QkZCXHU2NTg3XHU2NzJDXHVGRjFBXHU1RTI2XHU5NTE5XHU4QkVGXHU3QzdCXHU1NzhCXHUzMDAxXHU2RDg4XHU2MDZGXHU1NDhDIGNhdXNlXHVGRjA4ZmV0Y2ggXHU3Njg0XHU3NzFGXHU1QjlFXHU1MzlGXHU1NkUwXHU4NUNGXHU1NzI4IGNhdXNlIFx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgY2F0Y2ggXHU1MjMwXHU3Njg0XHU0RUZCXHU2MTBGXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVycm9yRGV0YWlsKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAoIShlcnJvciBpbnN0YW5jZW9mIEVycm9yKSkgcmV0dXJuIFN0cmluZyhlcnJvcilcclxuICBjb25zdCBjYXVzZSA9IChlcnJvciBhcyB7IGNhdXNlPzogdW5rbm93biB9KS5jYXVzZVxyXG4gIGNvbnN0IGNhdXNlVGV4dCA9IGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZS5tZXNzYWdlIDogY2F1c2UgPyBTdHJpbmcoY2F1c2UpIDogJydcclxuICByZXR1cm4gY2F1c2VUZXh0ID8gYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1cdUZGMDhcdTUzOUZcdTU2RTBcdUZGMUEke2NhdXNlVGV4dH1cdUZGMDlgIDogYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1gXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjI5NVx1OTAxMlx1N0I1Nlx1NzU2NVx1RkYwOFx1NTE2OFx1NUM0MFx1NTlGRlx1NjAwMVx1RkYwOVxuLy9cbi8vIFBvbGljeSBcdTY2MkZcdTMwMENcdTY1NzRcdTRGNTNcdTgwRkRcdTRFMERcdTgwRkRcdTUzRDFcdTMwMDFcdTUzRDFcdTU5MUFcdTVGRUJcdTMwMERcdTc2ODRcdTU1MkZcdTRFMDBcdTkxNERcdTdGNkVcdTY3NjVcdTZFOTBcdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L3BvbGljeS5qc29uXHVGRjFBXG4vLyAgIC0gXHU2QkNGXHU2QjIxXHU2Mjk1XHU5MDEyXHU5MEZEXHU3M0IwXHU4QkZCXHU2NTg3XHU0RUY2XHVGRjBDXHU2NTM5XHU1QjhDXHU0RTBEXHU3NTI4XHU5MUNEXHU1NDJGXHVGRjBDXHU0RTBCXHU0RTAwXHU2NzYxXHU1MkE4XHU0RjVDXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA4XHU4QkJFXHU4QkExXHU2NTg3XHU2ODYzXHU4OTgxXHU2QzQyXHU3Njg0XHU3MEVEXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4IC8gSlNPTiBcdTU3NEZcdTYzODkgLyBcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTY1RjZcdTkwMDBcdTU2REVcdTlFRDhcdThCQTRcdTUwM0NcdUZGMENcdTRFMERcdTk2M0JcdTU4NUVcdTYyOTVcdTkwMTJcdUZGMUJcbi8vICAgLSBcdTVCQTFcdTYyNzkgLyBcdTYyQUJcdTk3MzIgLyBcdTY1NEZcdTYxMUZcdTVCNTdcdTZCQjVcdTdCNDlcdTdFRjRcdTVFQTZcdTdCNDlcdTVCRjlcdTVFOTRcdTZCNjVcdTlBQTRcdTg0M0RcdTU3MzBcdTY1RjZcdUZGMENcdTVFMjZcdTc3NDBcdTZEODhcdThEMzlcdTkwM0JcdThGOTFcdTRFMDBcdThENzdcdTU2REVcdTUyMzBcdThGRDlcdTkxQ0NcdUZGMENcdTRFMERcdTYzRDBcdTUyNERcdTUzNjBcdTRGNERcdTMwMDJcbi8vXG4vLyBcdTRFMEVcdTMwMENcdTRGMUFcdThCRERcdTY3NDNcdTk2NTBcdTMwMERcdUZGMDhhY2Nlc3MuanNvblx1RkYwQ1x1ODlDMSBjb3JlL3N0b3JlL2FjY2Vzcy50c1x1RkYwOVx1NzY4NFx1NTIwNlx1NURFNVx1RkYxQVxuLy8gICBQb2xpY3kgXHU3QkExXHU1MTY4XHU1QzQwXHU1OUZGXHU2MDAxXHVGRjA4XHU0RUJBXHU2MjRCXHU4QzAzXHUzMDAxXHU3MEVEXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjBDYWNjZXNzIFx1N0JBMVx1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1OEJGQlx1NTE5OVx1NjM4OFx1Njc0M1x1RkYwOFx1NjczQVx1NTY2OFx1NTE5OVx1MzAwMVx1NjRBNFx1OTUwMFx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1RkYxQlxuLy8gICBcdTRFMjRcdThGQjlcdTkwRkRcdThGQzdcdTYyNERcdTUzRDFcdUZGMENcdTRFRkJcdTRGNTVcdTRFMDBcdThGQjlcdTkwRkRcdTgwRkRcdTYyRDJcdUZGMENcdThDMDFcdTRFNUZcdTRFMERcdTgwRkRcdThEOEFcdThGQzdcdTUzRTZcdTRFMDBcdThGQjlcdTY1M0VcdTg4NENcdTMwMDJcbi8vXG4vLyBcdTlFRDhcdThCQTRcdTUwM0NcdTUyM0JcdTYxMEZcdTRFMEVcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTVCRjlcdTlGNTBcdUZGMUFcdTdGQTRcdTZEODhcdTYwNkYgMyBcdTY3NjEvXHU1QzBGXHU2NUY2XHUzMDAxXHU3OUMxXHU4MDRBIDUgXHU2NzYxL1x1NUMwRlx1NjVGNlx1RkYwQ1x1NjAzQlx1NUYwMFx1NTE3M1x1OUVEOFx1OEJBNFx1NUYwMFx1MzAwMlxuXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xuXG5pbXBvcnQgeyByZWFkSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5cbi8qKiBQb2xpY3kgXHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyICovXG5leHBvcnQgY29uc3QgUE9MSUNZX0ZJTEUgPSAncG9saWN5Lmpzb24nXG5cbi8qKiBcdTdCNTZcdTc1NjVcdTdFRDNcdTY3ODRcdUZGMUFcdTUzRUFcdTY3MDlcdThGRDlcdTRFMDlcdTk4NzlcdTU3MjhcdTYyOTVcdTkwMTJcdTk0RkVcdThERUZcdTkxQ0NcdTc1MUZcdTY1NDhcdUZGMENcdTUxNzZcdTRGNTlcdTdFRjRcdTVFQTZcdTU0MEVcdTdFRURcdTZCNjVcdTlBQTRcdTUxOERcdTVFMjZcdTU2REVcdTY3NjVcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUG9saWN5IHtcbiAgLyoqIFx1NjAzQlx1NUYwMFx1NTE3M1x1RkYxQVx1NTE3M1x1OTVFRFx1NjVGNlx1NEUwMFx1NTIwN1x1NUJGOVx1NTkxNlx1NTJBOFx1NEY1Q1x1NTNFQVx1NTE5OVx1NUJBMVx1OEJBMVx1MzAwMVx1NEUwRFx1NzcxRlx1NTNEMVx1RkYwOFx1NEUzQlx1NEVCQVx1OTAxQVx1OTA1M1x1NEU1Rlx1NEUwRFx1NEY4Qlx1NTkxNlx1RkYwOVx1MzAwMiAqL1xuICBtYXN0ZXJTd2l0Y2g6IGJvb2xlYW5cbiAgLyoqIFx1NTE0MVx1OEJCOFx1NzY4NFx1NTJBOFx1NEY1Q1x1ODBGRFx1NTI5Qlx1RkYwQ1x1NEY4Qlx1NTk4MiBncm91cC5wb3N0IC8gdXNlci5kbVx1MzAwMiAqL1xuICBjYXBhYmlsaXRpZXM6IHN0cmluZ1tdXG4gIC8qKiBcdTk2NTBcdTk4OTFcdTg5QzRcdTUyMTlcdUZGMENcdTRGOEJcdTU5ODIgeyBcImdyb3VwLnBvc3RcIjogXCIzL2hvdXJcIiB9XHVGRjFCXHU0RTNCXHU0RUJBXHU5MDFBXHU5MDUzXHU1MTREXHU5NjUwXHU5ODkxXHVGRjA4XHU0RkREXHU1RTk1XHU5MDFBXHU3N0U1XHU0RTBEXHU1M0Q3XHU2RDJBXHU2Q0RCXHU2MkQ2XHU3RDJGXHVGRjA5XHUzMDAyICovXG4gIHJhdGVMaW1pdDogUmVjb3JkPHN0cmluZywgc3RyaW5nPlxufVxuXG4vKiogXHU5RUQ4XHU4QkE0XHU3QjU2XHU3NTY1XHVGRjFBXHU2MDNCXHU1RjAwXHU1MTczXHU1RjAwXHUzMDAxXHU3RkE0IDMgXHU2NzYxL1x1NUMwRlx1NjVGNlx1MzAwMVx1NzlDMVx1ODA0QSA1IFx1Njc2MS9cdTVDMEZcdTY1RjZcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBERUZBVUxUX1BPTElDWTogUG9saWN5ID0ge1xuICBtYXN0ZXJTd2l0Y2g6IHRydWUsXG4gIGNhcGFiaWxpdGllczogWydncm91cC5yZWFkJywgJ2dyb3VwLnBvc3QnLCAndXNlci5kbSddLFxuICByYXRlTGltaXQ6IHsgJ2dyb3VwLnBvc3QnOiAnMy9ob3VyJywgJ3VzZXIuZG0nOiAnNS9ob3VyJyB9LFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1NjU3MFx1N0VDNFx1RkYxQlx1NEUwRFx1NjYyRlx1NjU3MFx1N0VDNFx1NjVGNlx1NzUyOFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwQ1x1N0E3QVx1NjU3MFx1N0VDNFx1NEZERFx1NjMwMVx1NEUzQVx1N0E3QVx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2NTcwXHU3RUM0XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzU3RyaW5nQXJyYXkodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiByZWFkb25seSBzdHJpbmdbXSk6IHN0cmluZ1tdIHtcbiAgaWYgKCFBcnJheS5pc0FycmF5KHZhbHVlKSkgcmV0dXJuIFsuLi5mYWxsYmFja11cbiAgcmV0dXJuIHZhbHVlXG4gICAgLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgc3RyaW5nID0+IHR5cGVvZiBpdGVtID09PSAnc3RyaW5nJylcbiAgICAubWFwKChpdGVtKSA9PiBpdGVtLnRyaW0oKSlcbiAgICAuZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSAnJylcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTMwMENcdTgwRkRcdTUyOUIgXHUyMTkyIFx1OTY1MFx1OTg5MVx1ODlDNFx1NTIxOVx1MzAwRFx1ODg2OFx1RkYxQlx1N0YzQVx1NUI1N1x1NkJCNVx1NzUyOFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwQ1x1NjYzRVx1NUYwRlx1N0E3QVx1NUJGOVx1OEM2MVx1ODg2OFx1NzkzQVx1NEUwRFx1OTY1MFx1OTg5MVx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU5NjUwXHU5ODkxXHU4ODY4XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzUmF0ZUxpbWl0KHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogUmVjb3JkPHN0cmluZywgc3RyaW5nPik6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4ge1xuICBpZiAodmFsdWUgPT09IG51bGwgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHZhbHVlKSkgcmV0dXJuIHsgLi4uZmFsbGJhY2sgfVxuICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fVxuICBmb3IgKGNvbnN0IFtrZXksIHJ1bGVdIG9mIE9iamVjdC5lbnRyaWVzKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSkge1xuICAgIGlmICh0eXBlb2YgcnVsZSA9PT0gJ3N0cmluZycgJiYgcnVsZS50cmltKCkgIT09ICcnKSBvdXRba2V5LnRyaW0oKV0gPSBydWxlLnRyaW0oKVxuICB9XG4gIHJldHVybiBvdXRcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTVCOENcdTY1NzQgUG9saWN5XHVGRjFCXHU3RjNBXHU1QjU3XHU2QkI1XHU1ODZCXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBcdTY1ODdcdTRFRjZcdTkxQ0NcdTU5MUFcdTUxRkFcdTY3NjVcdTc2ODRcdTY3MkFcdTc3RTVcdTVCNTdcdTZCQjVcdUZGMDhcdTZCRDRcdTU5ODJcdTY1RTdcdTcyNDhcdTUzNjBcdTRGNERcdTVCNTdcdTZCQjVcdUZGMDlcdTc2RjRcdTYzQTVcdTVGRkRcdTc1NjVcdUZGMENcdTRFMERcdTYyQTVcdTk1MTlcdTMwMDJcbiAqIEBwYXJhbSByYXcgXHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTdCNTZcdTc1NjVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZVBvbGljeShyYXc6IHVua25vd24pOiBQb2xpY3kge1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgbWFzdGVyU3dpdGNoOiB0eXBlb2Ygc3JjLm1hc3RlclN3aXRjaCA9PT0gJ2Jvb2xlYW4nID8gc3JjLm1hc3RlclN3aXRjaCA6IERFRkFVTFRfUE9MSUNZLm1hc3RlclN3aXRjaCxcbiAgICBjYXBhYmlsaXRpZXM6IGFzU3RyaW5nQXJyYXkoc3JjLmNhcGFiaWxpdGllcywgREVGQVVMVF9QT0xJQ1kuY2FwYWJpbGl0aWVzKSxcbiAgICByYXRlTGltaXQ6IGFzUmF0ZUxpbWl0KHNyYy5yYXRlTGltaXQsIERFRkFVTFRfUE9MSUNZLnJhdGVMaW1pdCksXG4gIH1cbn1cblxuLyoqIFx1N0I1Nlx1NzU2NVx1OEJGQlx1NTNENlx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBQb2xpY3lTdG9yZSB7XG4gIC8qKiBwb2xpY3kuanNvbiBcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTk3NjJcdTY3N0YgLyBcdTYzOTJcdTk2OUNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgZmlsZTogc3RyaW5nXG4gIC8qKiBcdTczQjBcdThCRkJcdTVGNTNcdTUyNERcdTdCNTZcdTc1NjVcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTc1MjhcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDIgKi9cbiAgY3VycmVudCgpOiBQb2xpY3lcbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDBcdTdCNTZcdTc1NjVcdTVCNThcdTUwQThcdTMwMDJcbiAqIFx1NEUwRFx1N0YxM1x1NUI1OFx1RkYxQVx1NjU4N1x1NEVGNlx1NUY4OFx1NUMwRlx1RkYwQ1x1NkJDRlx1NkIyMVx1NjI5NVx1OTAxMlx1OEJGQlx1NEUwMFx1NkIyMVx1RkYwQ1x1NjI0RFx1ODBGRFx1NEZERFx1OEJDMVx1NjUzOVx1NUI4QyBQb2xpY3kgXHU0RTBCXHU0RTAwXHU2NzYxXHU1MkE4XHU0RjVDXHU1MzczXHU3NTFGXHU2NTQ4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucy5kYXRhRGlyIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1MzAwMlxuICogQHJldHVybnMgXHU3QjU2XHU3NTY1XHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVQb2xpY3lTdG9yZShvcHRpb25zOiB7IGRhdGFEaXI6IHN0cmluZyB9KTogUG9saWN5U3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsIFBPTElDWV9GSUxFKVxuICByZXR1cm4ge1xuICAgIGZpbGUsXG4gICAgY3VycmVudCgpOiBQb2xpY3kge1xuICAgICAgcmV0dXJuIG5vcm1hbGl6ZVBvbGljeShyZWFkSnNvbjx1bmtub3duPihmaWxlLCBudWxsKSlcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2OEMwXHU2RDRCXHVGRjFBXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1OTdEXHU3Njg0XHU5MEEzXHU0RUZEXHU1NzI4XHU0RTBEXHU1NzI4XHUzMDAxXHU1QjgzXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU0OEMgdG9rZW4gXHU2NjJGXHU1OTFBXHU1QzExXHUzMDAxXHU3RjUxXHU1MTczXHU2RDNCXHU2Q0ExXHU2RDNCXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1MzAwQ1x1NzcwQlx1MzAwRFx1NEUwRFx1MzAwQ1x1N0JBMVx1MzAwRFx1RkYxQVx1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NTQyRlx1NTJBOFx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOEVVTEEgNS40IFx1NzY4NFx1OEZCOVx1NzU0Q1x1RkYwOVx1MzAwMlxyXG4vLyBcdTU0MkZcdTUwNUNcdTMwMDFcdTZDRThcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY1M0VcdTU3MjggbWFuYWdlci50c1x1RkYwOFx1NEUwQlx1NEUwMFx1OTYzNlx1NkJCNVx1RkYwOVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NjNEMFx1NEY5Qlx1NjcwMFx1NUMwRlx1OEZERVx1NjNBNVx1OTVFRFx1NzNBRlx1ODk4MVx1NzUyOFx1NzY4NFx1OEJGQlx1ODBGRFx1NTI5Qlx1MzAwMlxyXG5cclxuaW1wb3J0IG5ldCBmcm9tICdub2RlOm5ldCdcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2ODRcdTRFMEJcdThGN0RcdTU3MzBcdTU3NDBcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTdFRDlcdTRFM0JcdTRFQkFcdTYzMDdcdThERUZcdTc1MjhcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERPV05MT0FEX1BBR0UgPSAnaHR0cHM6Ly9naXRodWIuY29tL1Nub3dMdW1hL1Nub3dMdW1hL3JlbGVhc2VzL2xhdGVzdCdcclxuXHJcbi8qKiBcdTVCODlcdTg4QzVcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUFcdTVCNTdcdTZCQjVcdTYwNTJcdTVCOUFcdTVCNThcdTU3MjhcdUZGMENcdTg4QzVcdTZDQTFcdTg4QzVcdTc3MEIgaW5zdGFsbGVkXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5zdGFsbEluZm8ge1xyXG4gIC8qKiBcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDkgaW5kZXgubWpzXHUzMDAyICovXHJcbiAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NkNBMVx1ODhDNSAvIFx1ODhDNVx1NUY5N1x1NEUwRFx1NUJGOVx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYxQlx1ODhDNVx1NTk3RFx1NEU4Nlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1ODlDNFx1ODMwM1x1NTMxNlx1NTQwRVx1NzY4NFx1NzZFRVx1NUY1NVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTE2NVx1NTNFM1x1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGVudHJ5OiBzdHJpbmdcclxuICAvKiogXHU4MUVBXHU1RTI2XHU3Njg0IG5vZGUuZXhlXHVGRjFCXHU3QTdBID0gXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU1NDJGXHU1MkE4XHUzMDAyICovXHJcbiAgbm9kZUV4ZTogc3RyaW5nXHJcbiAgLyoqIFx1NzI0OFx1NjcyQ1x1NTNGN1x1RkYwQ1x1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NjYyRiAnPydcdTMwMDIgKi9cclxuICB2ZXJzaW9uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODRcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVFMjYgZm91bmQgXHU4ODY4XHU3OTNBXHU4MUYzXHU1QzExXHU4QkZCXHU1MjMwXHU0RTAwXHU0RTJBXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGV0ZWN0ZWRFbmRwb2ludCBleHRlbmRzIE9uZUJvdEVuZHBvaW50IHtcclxuICBmb3VuZDogYm9vbGVhblxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjBDXHU1NzRGXHU2Mzg5XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTUzRUZcdTgwRkRcdTg4QUJcdTRFQkFcdTYyNEJcdTY1MzlcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFkSnNvblNhZmUoZmlsZTogc3RyaW5nKTogdW5rbm93biB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NjdEMFx1NEUyQVx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NUMzMVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwQ1x1NEZERFx1OEJDMVx1NTNFRlx1NUI4OVx1NTE2OFx1OEJGQlx1NUM1RVx1NjAyN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2JqZWN0QXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIHt9XHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gY2hpbGQgJiYgdHlwZW9mIGNoaWxkID09PSAnb2JqZWN0JyA/IChjaGlsZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzdHJpbmdBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuICcnXHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gdHlwZW9mIGNoaWxkID09PSAnc3RyaW5nJyA/IGNoaWxkIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NjU3MFx1N0VDNFx1OTFDQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1MzAwQ2VuYWJsZSBcdTRFMERcdTRFM0EgZmFsc2VcdTMwMERcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTkwRkRcdTZDQTFcdTY3MDlcdTVDMzFcdTkwMDBcdTU2REVcdTdCMkNcdTRFMDBcdTRFMkFcdTUxNDNcdTdEMjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2NzJBXHU3N0U1XHU1MDNDXHVGRjA4XHU2NzFGXHU2NzFCXHU2NjJGXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwaWNrU2VydmVyKGxpc3Q6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwge1xyXG4gIGlmICghQXJyYXkuaXNBcnJheShsaXN0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBpdGVtcyA9IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICByZXR1cm4gaXRlbXMuZmluZCgoaXRlbSkgPT4gaXRlbS5lbmFibGUgIT09IGZhbHNlKSA/PyBpdGVtc1swXSA/PyBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4QzBcdTZENEIgU25vd0x1bWEgXHU2NjJGXHU1NDI2XHU4OEM1XHU1OTdEXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRldGVjdEluc3RhbGwoZGlyOiBzdHJpbmcpOiBJbnN0YWxsSW5mbyB7XHJcbiAgY29uc3QgdGFyZ2V0ID0gU3RyaW5nKGRpciB8fCAnJykudHJpbSgpXHJcbiAgaWYgKCF0YXJnZXQpIHJldHVybiB7IGluc3RhbGxlZDogZmFsc2UsIHJlYXNvbjogJ1x1OEZEOFx1NkNBMVx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTUnLCBkaXI6ICcnLCBlbnRyeTogJycsIG5vZGVFeGU6ICcnLCB2ZXJzaW9uOiAnJyB9XHJcbiAgaWYgKC9bXlxceDAwLVxceDdmXS8udGVzdCh0YXJnZXQpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246ICdcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTRFMkRcdTY1ODdcdUZGMENcdThCRjdcdTYzNjJcdTYyMTBcdTdFQUZcdTgyRjFcdTY1ODdcdThERUZcdTVGODRcdUZGMDhcdTRGOEJcdTU5ODIgRDpcXFxcU25vd0x1bWFcdUZGMDknLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IGVudHJ5ID0gam9pbih0YXJnZXQsICdpbmRleC5tanMnKVxyXG4gIGlmICghZXhpc3RzU3luYyhlbnRyeSkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogYFx1NTcyOCAke3RhcmdldH0gXHU5MUNDXHU2Q0ExXHU2MjdFXHU1MjMwIGluZGV4Lm1qc1x1RkYwQ1x1OEJGN1x1Nzg2RVx1OEJBNCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRGNERcdTdGNkVgLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IG5vZGVFeGUgPSBqb2luKHRhcmdldCwgJ25vZGUuZXhlJylcclxuICBjb25zdCByZWxlYXNlID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncmVsZWFzZS5qc29uJykpXHJcbiAgY29uc3QgcGtnID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncGFja2FnZS5qc29uJykpXHJcbiAgY29uc3QgdmVyc2lvbiA9IHN0cmluZ0F0KHJlbGVhc2UsICd2ZXJzaW9uJykgfHwgc3RyaW5nQXQocGtnLCAndmVyc2lvbicpIHx8ICc/J1xyXG4gIHJldHVybiB7IGluc3RhbGxlZDogdHJ1ZSwgcmVhc29uOiAnJywgZGlyOiB0YXJnZXQsIGVudHJ5LCBub2RlRXhlOiBleGlzdHNTeW5jKG5vZGVFeGUpID8gbm9kZUV4ZSA6ICcnLCB2ZXJzaW9uIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgT25lQm90IEhUVFAgLyBXUyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW5cdTMwMDJcclxuICogXHU1MzU1XHU1M0Y3XHU4OTg2XHU3NkQ2XHU2NTg3XHU0RUY2IG9uZWJvdF88dWluPi5qc29uIFx1OTFDQyBtb2RlPXNuYXBzaG90IFx1NjVGNlx1ODg2OFx1NzkzQVx1MzAwQ1x1NjU3NFx1NEVGRFx1NUZFQlx1NzE2N1x1MzAwRFx1RkYwQ1x1NEUwRFx1NTE4RFx1NTQ4Q1x1NTE2OFx1NUM0MFx1NTNFMFx1NTJBMFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcGFyYW0gdWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU1NzMwXHU1NzQwXHVGRjFCXHU0RTAwXHU0RTJBXHU5MEZEXHU2Q0ExXHU4QkZCXHU1MjMwXHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZE9uZUJvdEVuZHBvaW50KGRpcjogc3RyaW5nLCB1aW46IHN0cmluZyk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gIGNvbnN0IGNmZ0RpciA9IGpvaW4oU3RyaW5nKGRpciB8fCAnJykudHJpbSgpLCAnY29uZmlnJylcclxuICBjb25zdCBnbG9iYWwgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsICdvbmVib3QuanNvbicpKVxyXG4gIGNvbnN0IHBlciA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgYG9uZWJvdF8ke1N0cmluZyh1aW4gfHwgJycpLnRyaW0oKX0uanNvbmApKVxyXG4gIGNvbnN0IHNuYXBzaG90ID0gc3RyaW5nQXQocGVyLCAnbW9kZScpID09PSAnc25hcHNob3QnXHJcbiAgY29uc3Qgc291cmNlcyA9IHNuYXBzaG90ID8gW3Blcl0gOiBbZ2xvYmFsLCBwZXJdLmZpbHRlcigoaXRlbSkgPT4gaXRlbSAhPT0gbnVsbClcclxuICBsZXQgaHR0cDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGxldCB3czogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMpIHtcclxuICAgIGNvbnN0IG5ldHdvcmtzID0gb2JqZWN0QXQoc291cmNlLCAnbmV0d29ya3MnKVxyXG4gICAgY29uc3QgZm91bmRIdHRwID0gcGlja1NlcnZlcihuZXR3b3Jrcy5odHRwU2VydmVycylcclxuICAgIGNvbnN0IGZvdW5kV3MgPSBwaWNrU2VydmVyKG5ldHdvcmtzLndzU2VydmVycylcclxuICAgIGlmIChmb3VuZEh0dHApIGh0dHAgPSBmb3VuZEh0dHBcclxuICAgIGlmIChmb3VuZFdzKSB3cyA9IGZvdW5kV3NcclxuICB9XHJcbiAgY29uc3QgaHR0cFNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gaHR0cFxyXG4gIGNvbnN0IHdzU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSB3c1xyXG5cclxuICAvKipcclxuICAgKiBcdTc2RDFcdTU0MkNcdTU3MjggMC4wLjAuMCAvIDo6IFx1NjVGNlx1NjM2Mlx1NjIxMFx1NjcyQ1x1NjczQVx1NTZERVx1NzNBRlx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU0RThFXHU4RkRFXHU2M0E1XHU3Njg0IGhvc3RcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBob3N0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgaG9zdCA9IHN0cmluZ0F0KHNlcnZlciwgJ2hvc3QnKVxyXG4gICAgcmV0dXJuICFob3N0IHx8IGhvc3QgPT09ICcwLjAuMC4wJyB8fCBob3N0ID09PSAnOjonID8gJzEyNy4wLjAuMScgOiBob3N0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODRcdTdBRUZcdTUzRTNcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0FFRlx1NTNFM1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1OEJGQlx1NEUwRFx1NTIzMFx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBvcnRPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBpZiAoIXNlcnZlcikgcmV0dXJuICcnXHJcbiAgICBjb25zdCBwb3J0ID0gc2VydmVyLnBvcnRcclxuICAgIHJldHVybiB0eXBlb2YgcG9ydCA9PT0gJ251bWJlcicgPyBTdHJpbmcocG9ydCkgOiB0eXBlb2YgcG9ydCA9PT0gJ3N0cmluZycgPyBwb3J0IDogJydcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NCBwYXRoXHVGRjA4Jy8nIFx1N0I0OVx1NEU4RVx1NkNBMVx1NjcwOVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RUU1IC8gXHU1RjAwXHU1OTM0XHU3Njg0XHU4REVGXHU1Rjg0XHU2MjE2XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcGF0aE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHBhdGggPSBzdHJpbmdBdChzZXJ2ZXIsICdwYXRoJylcclxuICAgIHJldHVybiBwYXRoICYmIHBhdGggIT09ICcvJyA/IChwYXRoLnN0YXJ0c1dpdGgoJy8nKSA/IHBhdGggOiBgLyR7cGF0aH1gKSA6ICcnXHJcbiAgfVxyXG5cclxuICBjb25zdCBodHRwUG9ydCA9IHBvcnRPZihodHRwU2VydmVyKVxyXG4gIGNvbnN0IHdzUG9ydCA9IHBvcnRPZih3c1NlcnZlcilcclxuICBjb25zdCBodHRwVG9rZW4gPSBzdHJpbmdBdChodHRwU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIGNvbnN0IHdzVG9rZW4gPSBzdHJpbmdBdCh3c1NlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICByZWdpc3RlclNlY3JldChodHRwVG9rZW4pXHJcbiAgcmVnaXN0ZXJTZWNyZXQod3NUb2tlbilcclxuICByZXR1cm4ge1xyXG4gICAgaHR0cFVybDogaHR0cFBvcnQgPyBgaHR0cDovLyR7aG9zdE9mKGh0dHBTZXJ2ZXIpfToke2h0dHBQb3J0fSR7cGF0aE9mKGh0dHBTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIHdzVXJsOiB3c1BvcnQgPyBgd3M6Ly8ke2hvc3RPZih3c1NlcnZlcil9OiR7d3NQb3J0fSR7cGF0aE9mKHdzU2VydmVyKX1gIDogJycsXHJcbiAgICBodHRwVG9rZW4sXHJcbiAgICB3c1Rva2VuLFxyXG4gICAgZm91bmQ6IEJvb2xlYW4oaHR0cFBvcnQgfHwgd3NQb3J0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTU3MzBcdTU3NDBcdTkxQ0NcdTYyQzYgaG9zdCAvIHBvcnRcdUZGMDhcdTYzQTJcdTdBRUZcdTUzRTNcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHVybCBodHRwKHMpL3dzKHMpIFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0IFx1NEUwRSBwb3J0XHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbmRwb2ludEhvc3RQb3J0KHVybDogc3RyaW5nKTogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9IHwgbnVsbCB7XHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHBhcnNlZCA9IG5ldyBVUkwoU3RyaW5nKHVybCB8fCAnJykpXHJcbiAgICBjb25zdCBwb3J0ID0gTnVtYmVyKHBhcnNlZC5wb3J0IHx8IChwYXJzZWQucHJvdG9jb2wgPT09ICdodHRwczonIHx8IHBhcnNlZC5wcm90b2NvbCA9PT0gJ3dzczonID8gNDQzIDogODApKVxyXG4gICAgcmV0dXJuIHBhcnNlZC5ob3N0bmFtZSAmJiBwb3J0ID8geyBob3N0OiBwYXJzZWQuaG9zdG5hbWUsIHBvcnQgfSA6IG51bGxcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4RkRFXHU0RTBBXHVGRjA4XHU4MEZEXHU4RkRFID0gXHU2NzA5XHU3QTBCXHU1RThGXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB0YXJnZXQgaG9zdCBcdTRFMEUgcG9ydFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RkRFXHU2M0E1XHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1OEZERVx1NUY5N1x1NEUwQVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBvcnRPcGVuKFxyXG4gIHRhcmdldDogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9LFxyXG4gIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSxcclxuKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgY29uc3QgdGltZW91dE1zID0gb3B0aW9ucy50aW1lb3V0TXMgPz8gODAwXHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPGJvb2xlYW4+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlXHJcbiAgICBjb25zdCBzb2NrZXQgPSBuZXQuY29ubmVjdCh7IGhvc3Q6IHRhcmdldC5ob3N0LCBwb3J0OiB0YXJnZXQucG9ydCB9KVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTRGRERcdThCQzFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTVFNzZcdTk1MDBcdTZCQzFcdTYzQTJcdTZENEJcdTc1MjhcdTc2ODRcdThGREVcdTYzQTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSB2YWx1ZSBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBmaW5pc2ggPSAodmFsdWU6IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxyXG4gICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICBzb2NrZXQuZGVzdHJveSgpXHJcbiAgICAgIHJlc29sdmUodmFsdWUpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQuc2V0VGltZW91dCh0aW1lb3V0TXMsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgICBzb2NrZXQub25jZSgnY29ubmVjdCcsICgpID0+IGZpbmlzaCh0cnVlKSlcclxuICAgIHNvY2tldC5vbmNlKCdlcnJvcicsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1N0Y1MVx1NTE3M1x1NjYyRlx1NEUwRFx1NjYyRlx1NzcxRlx1NzY4NFx1NkQzQlx1Nzc0MFx1RkYwOFx1NEUwRFx1NTNFQVx1NzcwQlx1N0FFRlx1NTNFM1x1RkYwQ1x1ODAwQ1x1NjYyRlx1NzcxRlx1ODBGRFx1NTZERVx1NEUwMFx1NkIyMSBPbmVCb3QgXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAqIFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThERDFcdUZGMENcdTc2RjRcdTYzQTVcdTU5MERcdTc1MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNFRlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSByZXR1cm4gZmFsc2VcclxuICB0cnkge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vZ2V0X2xvZ2luX2luZm9gLCB7XHJcbiAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICBoZWFkZXJzLFxyXG4gICAgICBib2R5OiAne30nLFxyXG4gICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQob3B0aW9ucy50aW1lb3V0TXMgPz8gMTUwMCksXHJcbiAgICB9KVxyXG4gICAgY29uc3QganNvbiA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gbnVsbCkpIGFzIHsgc3RhdHVzPzogc3RyaW5nOyByZXRjb2RlPzogbnVtYmVyIH0gfCBudWxsXHJcbiAgICByZXR1cm4gQm9vbGVhbihqc29uICYmIChqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdThGREJcdTdBMEJcdTdCQTFcdTc0MDYgKyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFNub3dMdW1hIFx1NzY4NCBFVUxBIFx1N0IyQyA1LjQgXHU2NzYxXHVGRjFBXHU2MjhBXHU1QjgzXHUzMDBDXHU1RTc2XHU1MTY1XHU3QjJDXHU0RTA5XHU2NUI5XHU1Qjg5XHU4OEM1XHU1MzA1XHU2MjE2XHU5MDFBXHU4RkM3XHU4MUVBXHU1MkE4XHU1MzE2XHU4MTFBXHU2NzJDXHU5MEU4XHU3RjcyXHUzMDBEXHU5NzAwXHU4OTgxXHU0RjVDXHU4MDA1XHU0RTY2XHU5NzYyXHU2Mzg4XHU2NzQzXHUzMDAyXHJcbi8vICAgXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHUyMDE0XHUyMDE0XHU1M0VBXHU3QkExXHU3NDA2XHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OEM1XHU1OTdEXHUzMDAxXHU1RTc2XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU3NTRDXHU5NzYyXHU5MUNDXHU1NDBDXHU2MTBGXHU4RkM3XHU1MzRGXHU4QkFFXHU3Njg0XHU5MEEzXHU0RUZEXHU1MjZGXHU2NzJDXHUzMDAyXHJcbi8vIFx1MjZBMCBcdTZDMzhcdThGRENcdTRFMERcdTVGMDAgaG9va0F1dG9Mb2FkXHVGRjFBXHU1M0VBXHU3RUQ5XHUzMDBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjI0Qlx1NTJBOFx1NjNBNVx1NTE2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1NzhCMFx1OTBGRFx1NEUwRFx1NzhCMFx1MzAwMlxyXG4vLyAgIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1NjVGNlx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYxQVx1OTAwMFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdUZGMENcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhlY0ZpbGUsIHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgdHlwZSB7IENoaWxkUHJvY2VzcyB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHsgcmFuZG9tQnl0ZXMgfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi8uLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBlbmRwb2ludEhvc3RQb3J0LCBnYXRld2F5SGVhbHRoeSwgcG9ydE9wZW4gfSBmcm9tICcuL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFXZWJVaSwgU25vd0x1bWFXZWJVaUVycm9yIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MsIFNub3dMdW1hV2ViVWkgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1NTQyRlx1NTJBOCAvIFx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYxQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU1MkE4XHU0RjVDXHU2NjJGXHU1NDI2XHU2MjEwXHU1MjlGXHUzMDAyICovXHJcbiAgb2s6IGJvb2xlYW5cclxuICAvKiogXHU5NzYyXHU1NDExXHU0RTNCXHU0RUJBXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTVDNTVcdTc5M0FcdTY1RjZcdTk1RjRcdTdFQkZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdHRhY2hSZXN1bHQgZXh0ZW5kcyBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIGF0OiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjMxMVx1OTAwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OEZEQlx1N0EwQlx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJvdFByb2Nlc3NQaWNrIHtcclxuICAvKiogXHU5MDA5XHU0RTJEXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NkNBMVx1NkNENVx1NUI4OVx1NTE2OFx1NTczMFx1OTAwOVx1MzAwMiAqL1xyXG4gIHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGxcclxuICAvKiogXHU2Q0ExXHU5MDA5XHU0RTJEXHU2NUY2XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjA4XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0JBMVx1NzQwNiBTbm93THVtYSBcdTk3MDBcdTg5ODFcdTc2ODRcdTU5MTZcdTkwRThcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXJPcHRpb25zIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYwOFx1NzNCMFx1NTNENlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjUzOVx1OTE0RFx1N0Y2RVx1NTQwRVx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1N0JBMVx1NzQwNlx1NTY2OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRpcjogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NEZERFx1NUI1OFx1RkYwOFx1NjIxNlx1NjUzOVx1NjM4OVx1RkYwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQmF1dG89dHJ1ZSBcdTg4NjhcdTc5M0FcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdTMwMDIgKi9cclxuICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTUzRUFcdTdFRDlcdTVCODNcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDIgKi9cclxuICBib3RRUTogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NzUxRlx1NjU0OFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOHNub3dsdW1hIFx1NTMzQVx1NTdERlx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyIHtcclxuICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1OEJGN1x1NkM0Mlx1OEZEOFx1NkNBMVx1N0VEM1x1Njc1Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjI4QVx1NjMwOVx1OTRBRVx1NjYzRVx1NzkzQVx1NjIxMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlzU3RhcnRpbmcoKTogYm9vbGVhblxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdUZGMDhcdThGREVcdTcwQjlcdTRFNUZcdTUzRUFcdTRGMUEgc3Bhd24gXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdUZGMUJcdTUyMkJcdTc2ODRcdTUzRjdcdTRFMERcdTc4QjBcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NjNBNVx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHVGRjA4XHU2MjE2XHU2MzA3XHU1QjlBIHBpZFx1RkYwOVx1NzY4NFx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdUZGMDhcdTc1MzEgL3N0YXR1cyBcdThGNkVcdThCRTJcdTlBNzFcdTUyQThcdUZGMDlcdUZGMUFcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBTbm93THVtYSBcdTZDQTFcdTU3MjhcdThERDFcdTY1RjZcdTZDRThcdTUxNjVcdTk2OEZcdTRFNEJcdTZEODhcdTU5MzFcdUZGMENcdTRGNUNcdTVFOUZcdTY1RTdcdTdFRDNcdThCQkFcdUZGMUJcdTU3MjhcdThERDFcdTRFMTRcdTYyNEJcdTkxQ0NcdTY3MDlcdTY3MDlcdTY1NDhcdTc2N0JcdTVGNTUgdG9rZW4gXHU2NUY2XHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBXHJcbiAgICogXHU1M0VBXHU2MjhBXHUzMDBDXHU4RDI2XHU1M0Y3XHU3ODZFXHU4QkE0XHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU4RkRCXHU3QTBCXHU3Qjk3XHU0RjVDXHU1REYyXHU2M0E1XHU1MTY1XHVGRjFCXHU4QkE0XHU1MUZBXHU2NzY1XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHVGRjFCXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU3RUREXHU0RTBEXHU1MzQ3XHU3RUE3XHU2MjEwXHU1REYyXHU2M0E1XHU1MTY1XHUzMDAyXHJcbiAgICogXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjFBXHU2Q0ExIHRva2VuIFx1NjVGNlx1NTNFQVx1NjMwOVx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4RkRFXHU0RTBBXHU0RTRCXHU1NDBFXHU2ODM4XHU1QkY5XHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFBXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1QzMxXHU2NEE0XHU5NTAwXHU5MEEzXHU2QjIxXHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHU3NTI4XHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHU1Rjk3XHU1MjMwXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQoKTogc3RyaW5nXHJcbiAgLyoqIFx1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NTA1Q1x1NjM4OSBTbm93THVtYSBcdTIxOTIgXHU1MjIwXHU2NUU3XHU1MUVEXHU2MzZFIFx1MjE5MiBcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTkxQ0RcdTU0MkZcdTMwMDIgKi9cclxuICByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqXHJcbiAgICogXHU4MUVBXHU2MTA4XHUzMDBDXHU2M0QyXHU0RUY2XHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAxXHU0RjQ2IFNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1MzAwRFx1RkYxQVxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NURGMlx1NjVFMFx1NEVDRVx1NUY5N1x1NzdFNVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTIyMFx1NjM4OVx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NjVGNlx1NEYxQVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1RkYwOHRydWUgXHU4ODY4XHU3OTNBXHU2NUU3XHU1MUVEXHU2MzZFXHU1REYyXHU1MjIwXHUzMDAxXHU2NUIwXHU1QkM2XHU3ODAxXHU1REYyXHU0RkREXHU1QjU4XHVGRjBDXHU5MUNEXHU1NDJGIFNub3dMdW1hIFx1NTQwRVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3MkNcdTZCMjFcdTRGMUFcdThCRERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDhcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkEgLyBcdTY2MzVcdTc5RjAgLyBcdTYzQTdcdTUyMzZcdTUzRjAgdG9rZW5cdUZGMDlcdUZGMENcdTRFMERcdTUyQThcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICByZXNldCgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTNFQVx1NTE3M1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGRpc3Bvc2UoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkEgU25vd0x1bWEgXHU4RkRCXHU3QTBCXHVGRjA4XHU5NzYyXHU2NzdGXHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4OTgxXHU0RTBEXHU4OTgxXHU2NjNFXHU3OTNBXHUzMDBDXHU1MDVDXHU2QjYyXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgb3duc1Byb2Nlc3M6IGJvb2xlYW5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgcmVhZG9ubHkgbGFzdEF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjYzNVx1NzlGMFx1RkYwOFx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgd2VidWlVcmw6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU3Njg0XHU2NzAwXHU5NTdGXHU2NUY2XHU5NUY0XHU0RTBFXHU4RjZFXHU4QkUyXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFNUQVJUX1RJTUVPVVQgPSAyMDAwMFxyXG5jb25zdCBTVEFSVF9JTlRFUlZBTCA9IDUwMFxyXG5cclxuLyoqIFx1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1RkYxQVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NjgzOFx1NUJGOVx1NzY4NFx1NjcwMFx1NUMwRlx1OTVGNFx1OTY5NFx1RkYwOC9zdGF0dXMgXHU0RTI0XHU3OUQyXHU0RTAwXHU4RjZFXHVGRjBDXHU1MjJCXHU2QkNGXHU4RjZFXHU5MEZEXHU2MjUzXHU2MjcwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFJFQ09OQ0lMRV9JTlRFUlZBTCA9IDUwMDBcclxuLyoqIFx1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1RkYxQVx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NUJCRFx1OTY1MFx1NjcxRlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYwQ2hvb2sgXHU4RkRFXHU2M0E1XHU4RkQ4XHU2Q0ExXHU1RUZBXHU1OTdEXHU3Njg0XHU4RkQ5XHU1MUUwXHU3OUQyXHU1MTg1XHU1M0VBXHU4ODY1XHU0RTBEXHU0RjVDXHU1RTlGXHUzMDAyICovXHJcbmNvbnN0IFJFQ09OQ0lMRV9HUkFDRSA9IDE1MDAwXHJcblxyXG4vKiogXHU4RjZDXHU1M0QxIFNub3dMdW1hIFx1OEY5M1x1NTFGQVx1NjVGNlx1NEZERFx1NzU1OVx1NzY4NFx1ODg0Q1x1RkYxQVx1NTQ0QVx1OEI2Ni9cdTk1MTlcdThCRUZcdTMwMDFcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdUZGMDhIb29rXHVGRjA5XHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1MzAwMiAqL1xyXG5jb25zdCBSRUxBWV9LRUVQID0gL1xcYig/OldBUk58RVJST1J8RkFUQUwpXFxifFxcW0hvb2tcXF18XFxbT25lQm90Wy5cXF1dfFNub3dMdW1hIHN0YXJ0aW5nL1xyXG4vKiogXHU3RkE0XHU2MjEwXHU1NDU4XHU5ODg0XHU3MEVEXHU1M0VBXHU1NzI4XHU1OTMxXHU4RDI1XHU2NUY2XHU0RkREXHU3NTU5XHVGRjFBZmFpbGVkPTAgXHU2NjJGXHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHVGRjBDXHU2Q0ExXHU2NzA5XHU2MzkyXHU5NjlDXHU0RUY3XHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX1dBUk1VUF9GQUlMRUQgPSAvbWVtYmVyIHdhcm11cCBjb21wbGV0ZWQuKmZhaWxlZD1bMS05XS9cclxuXHJcbi8qKlxyXG4gKiBcdTdCNDlcdTRFMDBcdTRFMEJcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xyXG4gICAgc2V0VGltZW91dChyZXNvbHZlLCBtcylcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3Njg0XHU1RjNBXHU1RUE2XHU4OTgxXHU2QzQyXHVGRjA4XHU1NDhDXHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU4OUM0XHU1MjE5XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwdyBcdTVGODVcdTY4QzBcdTY3RTVcdTc2ODRcdTVCQzZcdTc4MDFcdTMwMDJcclxuICogQHJldHVybnMgXHU2Q0ExXHU2RUUxXHU4REIzXHU3Njg0XHU5MEEzXHU1MUUwXHU2NzYxXHVGRjFCXHU3QTdBXHU2NTcwXHU3RUM0ID0gXHU1NDA4XHU2ODNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcGFzc3dvcmRQcm9ibGVtcyhwdzogc3RyaW5nKTogc3RyaW5nW10ge1xyXG4gIGNvbnN0IHRleHQgPSBTdHJpbmcocHcgfHwgJycpXHJcbiAgY29uc3QgcnVsZXM6IEFycmF5PFtib29sZWFuLCBzdHJpbmddPiA9IFtcclxuICAgIFt0ZXh0Lmxlbmd0aCA+PSAxMCwgJ1x1ODFGM1x1NUMxMSAxMCBcdTRGNEQnXSxcclxuICAgIFsvW2Etel0vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTVDMEZcdTUxOTlcdTVCNTdcdTZCQ0QnXSxcclxuICAgIFsvW0EtWl0vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTU5MjdcdTUxOTlcdTVCNTdcdTZCQ0QnXSxcclxuICAgIFsvW15BLVphLXowLTlcXHNdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU3QjI2XHU1M0Y3XHVGRjA4XHU2QkQ0XHU1OTgyICEgQCAjXHVGRjA5J10sXHJcbiAgICBbIS9cXHMvLnRlc3QodGV4dCksICdcdTRFMERcdTgwRkRcdTY3MDlcdTdBN0FcdTY4M0MnXSxcclxuICBdXHJcbiAgcmV0dXJuIHJ1bGVzLmZpbHRlcigoW29rXSkgPT4gIW9rKS5tYXAoKFssIHdoeV0pID0+IHdoeSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1NkVFMVx1OERCMyBTbm93THVtYSBcdTg5QzRcdTUyMTlcdTc2ODRcdTVGM0FcdTVCQzZcdTc4MDFcdUZGMUFcdTIyNjUxMCBcdTRGNERcdTMwMDFcdTY3MDlcdTU5MjdcdTVDMEZcdTUxOTlcdTU0OENcdTdCMjZcdTUzRjdcdTMwMDFcdTY1RTBcdTdBN0FcdTY4M0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTBEXHU4OTgxXHU1MTk5XHU4RkRCXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZ2VuZXJhdGVQYXNzd29yZCgpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJvZHkgPSByYW5kb21CeXRlcygxOCkudG9TdHJpbmcoJ2Jhc2U2NHVybCcpLnJlcGxhY2UoL1stX10vZywgJycpXHJcbiAgcmV0dXJuIGBBYiR7Ym9keS5zbGljZSgwLCAxNil9IzkhYFxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0VBXHU2MzExXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMlx1OEJDNlx1NTIyQlx1NEUwRFx1NTFGQVx1Njc2NVx1NUMzMVx1OEZENFx1NTZERSBudWxsXHVGRjA4XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjA5XHUzMDAyXHJcbiAqXHJcbiAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NzY3Qlx1NUY1NVx1NTQwRVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1RkYwQ1x1NEY0NiBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTVCODNcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcclxuICogXHU2M0E1XHU4RkRCXHU1M0JCXHU1M0VBXHU0RjFBXHU1Rjk3XHU1MjMwXHU0RTAwXHU0RTJBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0IGhvb2tcdUZGMENcdThGRDhcdTRGMUFcdTYyOEFcdTMwMENcdTZDQTFcdTYzQTVcdTRFMEFcdTMwMERcdTk1MTlcdTYyQTVcdTYyMTBcdTMwMENcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdTMwMDJcclxuICogXHU1REYyXHU3RUNGXHU4QkE0XHU1MUZBXHU2NjJGXHU1MjJCXHU3Njg0XHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU2QzM4XHU4RkRDXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAqIEBwYXJhbSBsaXN0IFx1NjNBN1x1NTIzNlx1NTNGMFx1N0VEOVx1NzY4NFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMlxyXG4gKiBAcGFyYW0gYm90VWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU5MDA5XHU0RTJEXHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBFXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcGlja0JvdFByb2Nlc3MobGlzdDogcmVhZG9ubHkgU25vd0x1bWFQcm9jZXNzW10sIGJvdFVpbjogc3RyaW5nKTogQm90UHJvY2Vzc1BpY2sge1xyXG4gIGNvbnN0IGJvdCA9IFN0cmluZyhib3RVaW4gfHwgJycpLnRyaW0oKVxyXG4gIGNvbnN0IGFsbCA9IFsuLi5saXN0XVxyXG4gIGNvbnN0IG1pbmUgPSBhbGwuZmlsdGVyKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gIGlmIChtaW5lLmxlbmd0aCA+IDEpIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogJ1x1NjcwOVx1NTkxQVx1NEUyQVx1OEZEQlx1N0EwQlx1NThGMFx1NzlGMFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NjNBNVx1NTE2NScgfVxyXG4gIGNvbnN0IG9ubHkgPSBtaW5lWzBdXHJcbiAgaWYgKG9ubHkpIHJldHVybiB7IHByb2M6IG9ubHksIHJlYXNvbjogJycgfVxyXG4gIGNvbnN0IHVua25vd24gPSBhbGwuZmlsdGVyKChpdGVtKSA9PiAhaXRlbS51aW4pXHJcbiAgaWYgKHVua25vd24ubGVuZ3RoID4gMSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOlxyXG4gICAgICAgICdTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdThGRDlcdTUxRTBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1XHUzMDAyXHU1M0VBXHU1RjAwXHU3NzQwXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NTE4RFx1NzBCOVx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRCcsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IGxvbmUgPSB1bmtub3duWzBdXHJcbiAgaWYgKGxvbmUpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIHByb2M6IG51bGwsXHJcbiAgICAgIHJlYXNvbjogYCR7bG9uZS5waWR9IFx1OEZEQlx1N0EwQlx1NzY4NCBRUSBcdTY3MkFcdTc2N0JcdTVGNTVcdUZGMENcdThCRjdcdTUxNDhcdTc2N0JcdTVGNTUgJHtib3R9IFx1NzY4NCBRUSBcdTVCQTJcdTYyMzdcdTdBRUZgLFxyXG4gICAgfVxyXG4gIH1cclxuICByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246IGBcdThCRjdcdTYyNTNcdTVGMDAgJHtib3R9IFx1NzY4NCBRUSBcdTVCQTJcdTYyMzdcdTdBRUZgIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1MzAwQ1x1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTU5MzFcdThEMjVcdTMwMERcdTc2ODRcdTk1MTlcdThCRUZcdTdGRkJcdTYyMTBcdTRFM0JcdTRFQkFcdTgwRkRcdTY0Q0RcdTRGNUNcdTc2ODRcdThCRERcdUZGMUFcclxuICogXHU1QkM2XHU3ODAxXHU1QkY5XHU0RTBEXHU0RTBBXHVGRjA4dW5hdXRob3JpemVkXHVGRjA5XHU2NUY2XHVGRjBDXHU1RjE1XHU1QkZDXHU0RTNCXHU0RUJBXHU1M0JCXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU4MDBDXHU0RTBEXHU2NjJGXHU1M0VBXHU3NTI5XHU0RTAwXHU1M0U1XHUzMDBDXHU1QkM2XHU3ODAxXHU5NTE5XHU4QkVGXHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBlcnJvciBcdTYzNTVcdTgzQjdcdTUyMzBcdTc2ODRcdTk1MTlcdThCRUZcdTMwMDJcclxuICogQHJldHVybnMgXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBjb25zdCBtZXNzYWdlID0gKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlXHJcbiAgaWYgKGVycm9yIGluc3RhbmNlb2YgU25vd0x1bWFXZWJVaUVycm9yICYmIGVycm9yLmNvZGUgPT09ICd1bmF1dGhvcml6ZWQnKSB7XHJcbiAgICByZXR1cm4gYCR7bWVzc2FnZX1cdUZGMUFcdTYzRDJcdTRFRjZcdTRGRERcdTVCNThcdTc2ODRcdTVCQzZcdTc4MDFcdTU0OENcdTVGNTNcdTUyNERcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWEgXHU3Njg0XHU1QkM2XHU3ODAxXHU0RTBEXHU0RTAwXHU4MUY0XHVGRjBDXHU4QkY3XHU3MEI5XHU1MUZCXHUzMDBDXHU5MUNEXHU3RjZFXHU1QkM2XHU3ODAxXHUzMDBEYFxyXG4gIH1cclxuICByZXR1cm4gbWVzc2FnZVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU25vd0x1bWFNYW5hZ2VyT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdCQTFcdTc0MDZcdTU2NjhcdTVCOUVcdTRGOEJcdUZGMDhcdThGREJcdTdBMEJcdTUzRTVcdTY3QzRcdTU0OENcdTYzQTdcdTUyMzZcdTUzRjAgdG9rZW4gXHU5MEZEXHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKG9wdGlvbnM6IFNub3dMdW1hTWFuYWdlck9wdGlvbnMpOiBTbm93THVtYU1hbmFnZXIge1xyXG4gIGNvbnN0IHsgZGlyLCBwb3J0LCBib3RRUSwgZW5kcG9pbnQsIGxvZyB9ID0gb3B0aW9uc1xyXG4gIGNvbnN0IHdlYnVpOiBTbm93THVtYVdlYlVpID0gY3JlYXRlU25vd0x1bWFXZWJVaSh7IHBvcnQsIHBhc3N3b3JkOiBvcHRpb25zLnBhc3N3b3JkIH0pXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTU0MkZcdTUyQThcdTc2ODRcdUZGMENcdTYyMTZcdTgwMDVcdTVERjJcdTdFQ0ZcdTkwMDBcdTUxRkFcdTRFODZcdTMwMDIgKi9cclxuICBsZXQgY2hpbGQ6IENoaWxkUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1NEUyRFx1NzY4NFx1OTBBM1x1NEUwMFx1NkIyMVx1OEMwM1x1NzUyOFx1RkYwOFx1OEZERVx1NzBCOVx1NjMwOVx1OTRBRVx1NjVGNlx1NTkwRFx1NzUyOFx1NUI4M1x1RkYwQ1x1NEUwRFx1OTFDRFx1NTkwRCBzcGF3blx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHQgPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAvKiogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHUzMDAxXHU5NzYwXHU0RThCXHU1NDBFXHU2ODM4XHU1QkY5XHU2MjREXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjA4XHU1RjUzXHU1MjREXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHU0RTBEXHU0RjFBXHU0RUE3XHU3NTFGXHVGRjBDXHU3NTU5XHU3RUQ5IE9uZUJvdCBcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTRFMEFcdTU0MEVcdTc2ODRcdTY4MzhcdTVCRjlcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZ1ZlcmlmeTogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzJDXHU2QjIxXHU3NTMxXHU2MjExXHU0RUVDXHU2M0E1XHU1MTY1XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHUzMDAxXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3RJbmplY3RlZFBpZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3RjEzXHU1QjU4XHU5MUNDXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4L3N0YXR1cyBcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTUzRUFcdTgwRkRcdThCRkJcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgYm90Tmlja25hbWUgPSAnJ1xyXG4gIC8qKiBcdThGRDlcdTRFMkFcdTY2MzVcdTc5RjBcdTVCRjlcdTVFOTRcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUJcdTYzNjJcdTRFODZcdTUzRjdcdTVDMzFcdTRGNUNcdTVFOUZcdTY1RTdcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBsZXQgYm90Tmlja25hbWVGb3IgPSAnJ1xyXG4gIC8qKiBcdTRFMEFcdTRFMDBcdTZCMjFcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTc2ODRcdTY1RjZcdTk1RjRcdUZGMDhcdTVCRjlcdThEMjZcdTgyODJcdTZENDFcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTRFMDBcdTkwNERcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMENcdTUxOTlcdThGREJcdTdGMTNcdTVCNThcdTMwMDJcclxuICAgKiBAcGFyYW0gbGlzdCBTbm93THVtYSBcdTc3MEJcdTUyMzBcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0OiBTbm93THVtYVByb2Nlc3NbXSk6IHZvaWQge1xyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgaWYgKGJvdE5pY2tuYW1lRm9yICE9PSBib3QpIHtcclxuICAgICAgYm90Tmlja25hbWUgPSAnJ1xyXG4gICAgICBib3ROaWNrbmFtZUZvciA9IGJvdFxyXG4gICAgfVxyXG4gICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgaXRlbS5uaWNrbmFtZSlcclxuICAgIGlmIChmb3VuZCkgYm90Tmlja25hbWUgPSBmb3VuZC5uaWNrbmFtZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHU1NDE3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1QjU4XHU1NzI4XHU0RTE0XHU2Q0ExXHU5MDAwXHU1MUZBXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWxpdmUoKTogYm9vbGVhbiB7XHJcbiAgICByZXR1cm4gQm9vbGVhbihjaGlsZCAmJiBjaGlsZC5leGl0Q29kZSA9PT0gbnVsbCAmJiAhY2hpbGQua2lsbGVkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3RjUxXHU1MTczXHU3QUVGXHU1M0UzL1x1NjNBNVx1NTNFM1x1NjcwOVx1NkNBMVx1NjcwOVx1NTRDRFx1NUU5NFx1RkYwOFx1ODBGRFx1NTRDRFx1NUU5NCA9IFx1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1RkYwQ1x1NTIyQlx1OEQ3N1x1N0IyQ1x1NEU4Q1x1NEUyQVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NURGMlx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHByb2JlTGlzdGVuaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKGF3YWl0IGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50KCkpKSByZXR1cm4gdHJ1ZVxyXG4gICAgY29uc3QgdGFyZ2V0ID0gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLmh0dHBVcmwpID8/IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS53c1VybClcclxuICAgIHJldHVybiB0YXJnZXQgPyBwb3J0T3Blbih0YXJnZXQpIDogZmFsc2VcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI3RVx1NTFGQVx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMVx1NEUxNFx1Nzg2RVx1NUI5RVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRCBTbm93THVtYSBcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTY1RjZcdTg5ODFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTUzRUFcdThCQTRcdThERUZcdTVGODRcdTU3MjggU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFBXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU1QzMxXHU0RTBEXHU1MkE4XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2MjdFXHU0RTBEXHU1MjMwXHU3RUQ5IDBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBmaW5kUnVubmluZ1BpZCgpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gMFxyXG4gICAgY29uc3Qgb3V0ID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZSgnbmV0c3RhdCcsIFsnLWFubycsICctcCcsICdUQ1AnXSwgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LCAoZXJyb3IsIHN0ZG91dCkgPT5cclxuICAgICAgICByZXNvbHZlKFN0cmluZyhzdGRvdXQgfHwgJycpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIGNvbnN0IGxpbmUgPSBvdXRcclxuICAgICAgLnNwbGl0KC9cXHI/XFxuLylcclxuICAgICAgLmZpbmQoKGl0ZW0pID0+IG5ldyBSZWdFeHAoYDEyN1xcXFwuMFxcXFwuMFxcXFwuMToke3BvcnQoKX1cXFxccytcXFxcUytcXFxccytMSVNURU5JTkdgKS50ZXN0KGl0ZW0pKVxyXG4gICAgY29uc3QgcGlkID0gTnVtYmVyKGxpbmUgPyBsaW5lLnRyaW0oKS5zcGxpdCgvXFxzKy8pLnBvcCgpIDogMClcclxuICAgIGlmICghcGlkKSByZXR1cm4gMFxyXG4gICAgY29uc3QgZXhlUGF0aCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoXHJcbiAgICAgICAgJ3Bvd2Vyc2hlbGwuZXhlJyxcclxuICAgICAgICBbJy1Ob1Byb2ZpbGUnLCAnLU5vbkludGVyYWN0aXZlJywgJy1Db21tYW5kJywgYChHZXQtUHJvY2VzcyAtSWQgJHtwaWR9KS5QYXRoYF0sXHJcbiAgICAgICAgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LFxyXG4gICAgICAgIChlcnJvciwgc3Rkb3V0KSA9PiByZXNvbHZlKFN0cmluZyhzdGRvdXQgfHwgJycpLnRyaW0oKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICByZXR1cm4gZXhlUGF0aC50b0xvd2VyQ2FzZSgpLnN0YXJ0c1dpdGgoaW5zdC5kaXIudG9Mb3dlckNhc2UoKSkgPyBwaWQgOiAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHUzMDAyXHJcbiAgICogXHU1MTc4XHU1NzhCXHU1NzNBXHU2NjZGXHVGRjFBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU4OEFCXHU2RTA1XHU3QTdBIC8gXHU5MUNEXHU4OEM1XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1NkNBMVx1OTFDRFx1ODhDNVx1RkYwQ1x1NUI4M1x1NzY4NCBjb25maWcvd2VidWkuanNvbiBcdThGRDhcdTU3MjhcdTMwMDJcclxuICAgKiBcdTY1RTdcdTVCQzZcdTc4MDFcdTZDQTFcdTU3MzBcdTY1QjlcdTYyN0VcdTU2REVcdTY3NjVcdUZGMENcdTUzRUFcdTgwRkRcdTUwNUNcdTYzODlcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdTVCOUVcdTRGOEJcdTMwMDFcdTUyMjBcdTYzODlcdTUxRURcdTYzNkVcdUZGMENcdTUxOERcdTc1MUZcdTYyMTBcdTRFMDBcdTRFMkFcdTY1QjBcdTVCQzZcdTc4MDFcdTVCNThcdThGREJcdTkxNERcdTdGNkVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUwNUFcdTRFODZcdTgxRUFcdTYxMDhcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBoZWFsTWlzc2luZ1Bhc3N3b3JkKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKG9wdGlvbnMucGFzc3dvcmQoKSkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgY3JlZGVudGlhbEZpbGUgPSBqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKVxyXG4gICAgaWYgKCFleGlzdHNTeW5jKGNyZWRlbnRpYWxGaWxlKSkgcmV0dXJuIGZhbHNlXHJcbiAgICAvLyBcdTUxRURcdTYzNkVcdTUzRUFcdTU3MjhcdTU0MkZcdTUyQThcdTY1RjZcdThCRkJcdTUzRDZcdUZGMUFcdTRFMERcdTkxQ0RcdTU0MkZcdTVDMzFcdTYzNjJcdTRFMERcdTYzODlcdTVCQzZcdTc4MDFcdUZGMENcdTYyNDBcdTRFRTVcdTUxNDhcdTYyOEFcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdTVCOUVcdTRGOEJcdTUwNUNcdTYzODlcclxuICAgIGlmIChjaGlsZCkge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNoaWxkLmtpbGwoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgfVxyXG4gICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICBpZiAoIXBpZCkgcmV0dXJuIGZhbHNlIC8vIFx1N0FFRlx1NTNFM1x1ODhBQlx1NTIyQlx1NzY4NFx1N0EwQlx1NUU4Rlx1NTM2MFx1Nzc0MFx1RkYwQ1x1NTIyQlx1NEU3MVx1NTJBOFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NjEwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTkzMVx1OEQyNVx1RkYxQVx1NTA1Q1x1NEUwRFx1NjM4OSBTbm93THVtYVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOWApXHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgdHJ5IHtcclxuICAgICAgdW5saW5rU3luYyhjcmVkZW50aWFsRmlsZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTdFRTdcdTdFRURcdTc1MUZcdTYyMTBcdTVCQzZcdTc4MDFcdUZGMENcdTRFMEJcdTZCMjFcdTU0MkZcdTUyQThcdTUzRUZcdTgwRkRcdTRFQ0RcdTcxMzZcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgIH1cclxuICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKGdlbmVyYXRlUGFzc3dvcmQoKSwgdHJ1ZSlcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgbG9nLmluZm8oJ1x1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NURGMlx1NTIyMFx1OTY2NCBTbm93THVtYSBcdTY1RTdcdTUxRURcdTYzNkVcdTVFNzZcdTc1MUZcdTYyMTBcdTY1QjBcdTVCQzZcdTc4MDFcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4JylcclxuICAgIHJldHVybiB0cnVlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQjBcdTRFMDBcdTY3NjFcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTMwMDJcclxuICAgKiBAcGFyYW0gb2sgXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU4QkJBXHVGRjA4XHU1NDBDXHU2NUY2XHU1MTk5XHU4RkRCIGxhc3RBdHRhY2hcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWNvcmQob2s6IGJvb2xlYW4sIG1lc3NhZ2U6IHN0cmluZyk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2ssIG1lc3NhZ2UgfVxyXG4gICAgaWYgKG9rKSBsb2cuaW5mbyhtZXNzYWdlKVxyXG4gICAgZWxzZSBsb2cud2FybihtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1RkYxQVx1NjhDMFx1NkQ0Qlx1NzZFRVx1NUY1NSBcdTIxOTIgXHU5MDdGXHU1RjAwXHU1REYyXHU2NzA5XHU1QjlFXHU0RjhCIFx1MjE5MiBzcGF3biBcdTIxOTIgXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU1NkRFXHU4QkREXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbGF1bmNoKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cud2FybihgXHU0RTBEXHU4MEZEXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIH1cclxuICAgIC8vIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1ODhBQlx1NkUwNVx1OEZDN1x1MzAwMVNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1RkYxQVx1NTE0OFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1NjZGRlx1NjM4OVx1RkYwQ1x1NTQyNlx1NTIxOVx1NjJGRlx1N0E3QVx1NUJDNlx1NzgwMVx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgYXdhaXQgaGVhbE1pc3NpbmdQYXNzd29yZCgpXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MjhcdTMwMDFcdTYyMTZcdTgwMDUgT25lQm90IFx1N0FFRlx1NTNFM1x1NTcyOFx1RkYwQ1x1OTBGRFx1OEJGNFx1NjYwRVx1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQVx1NUI5RVx1NEY4Qlx1RkYxQVx1N0VERFx1NEUwRFx1NTE4RFx1OEQ3N1x1N0IyQ1x1NEU4Q1x1NEUyQVx1RkYwOFx1NEYxQVx1NjJBMlx1N0FFRlx1NTNFM1x1RkYwOVxyXG4gICAgaWYgKChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKSkge1xyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RTBEXHU1MThEXHU1NDJGXHU1MkE4XHU3QjJDXHU0RThDXHU0RTJBXHU1QjlFXHU0RjhCJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NEMnIH1cclxuICAgIH1cclxuICAgIC8vIFx1NjVCMFx1OEZEQlx1N0EwQlx1OEQ3N1x1Njc2NVx1NTQwRVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1OTBGRFx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1NEY1Q1x1NUU5Rlx1RkYxQlx1NURGMlx1N0VDRlx1NTcyOFx1OEREMVx1NzY4NFx1NjBDNVx1NTFCNVx1NEUwRFx1NTJBOFxyXG4gICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIGNvbnN0IGV4ZSA9IGluc3Qubm9kZUV4ZSB8fCBwcm9jZXNzLmV4ZWNQYXRoXHJcbiAgICBjb25zdCBlbnY6IE5vZGVKUy5Qcm9jZXNzRW52ID0geyAuLi5wcm9jZXNzLmVudiwgU05PV0xVTUFfSE9PS19BVVRPTE9BRDogJzAnLCBTTk9XTFVNQV9VUERBVEVfQ0hFQ0s6ICcwJyB9XHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX0hPT0tfQVVUT0xPQURfQUxMXHJcbiAgICBkZWxldGUgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFXHJcbiAgICBkZWxldGUgZW52Lk5PREVfT1BUSU9OU1xyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkRcclxuICAgIC8vIFx1NkNBMVx1NUUyNlx1ODFFQVx1NURGMVx1NzY4NCBub2RlLmV4ZVx1RkYxQVx1NzUyOFx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NzY4NCBOb2RlIFx1OEQ3N1x1Njc2NVx1RkYwOEVsZWN0cm9uIFx1NUJCRlx1NEUzQlx1ODk4MVx1OTc2MFx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NUY1M1x1NjY2RVx1OTAxQSBOb2RlIFx1OEREMVx1RkYwOVxyXG4gICAgaWYgKCFpbnN0Lm5vZGVFeGUpIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERSA9ICcxJ1xyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1MTY4XHU4MUVBXHU1MkE4XHVGRjFBXHU4RkQ4XHU2Q0ExXHU2NzA5XHU1MUVEXHU2MzZFXHU2NTg3XHU0RUY2XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU1MjFBXHU5MUNEXHU3RjZFXHVGRjA5XHU2NUY2XHVGRjBDXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RjNBXHU1QkM2XHU3ODAxXHU0RUE0XHU3RUQ5IFNub3dMdW1hIFx1NUY1M1x1NTIxRFx1NTlDQlx1NUJDNlx1NzgwMVxyXG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKSkge1xyXG4gICAgICBsZXQgcHcgPSBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgICAgaWYgKCFwdykge1xyXG4gICAgICAgIHB3ID0gZ2VuZXJhdGVQYXNzd29yZCgpXHJcbiAgICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQocHcsIHRydWUpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NEUzQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVCQzZcdTc4MDEnKVxyXG4gICAgICB9XHJcbiAgICAgIGVudi5TTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgPSBwd1xyXG4gICAgfVxyXG4gICAgbGV0IHByb2M6IENoaWxkUHJvY2Vzc1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvYyA9IHNwYXduKGV4ZSwgWycuL2luZGV4Lm1qcyddLCB7XHJcbiAgICAgICAgY3dkOiBpbnN0LmRpcixcclxuICAgICAgICBlbnYsXHJcbiAgICAgICAgd2luZG93c0hpZGU6IHRydWUsXHJcbiAgICAgICAgZGV0YWNoZWQ6IGZhbHNlLFxyXG4gICAgICAgIHN0ZGlvOiBbJ2lnbm9yZScsICdwaXBlJywgJ3BpcGUnXSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTQyRlx1NTJBOFx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgfVxyXG4gICAgY2hpbGQgPSBwcm9jXHJcbiAgICAvLyBcdTYzNjJcdThGREJcdTdBMEJcdTRFODZcdUZGMENcdTY1RTcgdG9rZW4gXHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RjZDXHU1M0QxXHU1QjUwXHU4RkRCXHU3QTBCXHU4RjkzXHU1MUZBXHVGRjFBXHU1M0VBXHU3NTU5XHU2MzkyXHU5NjlDXHU5NzAwXHU4OTgxXHU3Njg0XHU1NDRBXHU4QjY2XHU0RTBFXHU1MTczXHU5NTJFXHU3MkI2XHU2MDAxXHVGRjFCXHU1MUVEXHU2MzZFXHUzMDAxXHU4MDRBXHU1OTI5XHU2NjBFXHU3RUM2XHU1NDhDXHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHU0RTBEXHU4RkRCXHU2NUU1XHU1RkQ3XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gY2h1bmsgXHU0RTAwXHU2QkI1XHU4RjkzXHU1MUZBXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgcmVsYXkgPSAoY2h1bms6IEJ1ZmZlcik6IHZvaWQgPT4ge1xyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgY2h1bmsudG9TdHJpbmcoJ3V0ZjgnKS5zcGxpdCgvXFxyP1xcbi8pKSB7XHJcbiAgICAgICAgY29uc3QgdGV4dCA9IGxpbmUudHJpbSgpXHJcbiAgICAgICAgaWYgKCF0ZXh0KSBjb250aW51ZVxyXG4gICAgICAgIGlmICgvXHU1QkM2XHU3ODAxfHBhc3N3b3JkfGNyZWRlbnRpYWx8XHU1MUVEXHU2MzZFfHRva2VuL2kudGVzdCh0ZXh0KSkgY29udGludWVcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygnW0V2ZW50XScpIHx8IHRleHQuaW5jbHVkZXMoJ1tCcmlkZ2UuQWN0aW9uXScpKSBjb250aW51ZVxyXG4gICAgICAgIC8vIFx1NzY3RFx1NTQwRFx1NTM1NVx1RkYxQVx1NTQ0QVx1OEI2Ni9cdTk1MTlcdThCRUZcdTMwMDFcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHVGRjFCXHU4MDU0XHU3Q0ZCXHU0RUJBXHU3RjEzXHU1QjU4XHU3QjQ5XHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHU3NkY0XHU2M0E1XHU0RTIyXHU2Mzg5XHUzMDAyXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ3JrZXlzIGxvYWRlZCcpKSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGltcG9ydGFudCA9IFJFTEFZX0tFRVAudGVzdCh0ZXh0KSB8fCBSRUxBWV9XQVJNVVBfRkFJTEVELnRlc3QodGV4dClcclxuICAgICAgICBpZiAoIWltcG9ydGFudCkgY29udGludWVcclxuICAgICAgICBjb25zdCBjdXQgPSB0ZXh0LnNsaWNlKDAsIDQwMClcclxuICAgICAgICAvLyBcdTYyOEEgU25vd0x1bWEgXHU4MUVBXHU1RTI2XHU3Njg0XHU3RUE3XHU1MjJCXHU1RTI2XHU4RkM3XHU2NzY1XHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU1NDRBXHU4QjY2XHU0RTBEXHU0RjFBXHU4OEFCIGRlYnVnIFx1NkRGOVx1NkNBMVx1MzAwMlxyXG4gICAgICAgIGlmICgvXFxiKEVSUk9SfEZBVEFMKVxcYi8udGVzdCh0ZXh0KSkgbG9nLmVycm9yKGN1dClcclxuICAgICAgICBlbHNlIGlmICgvXFxiV0FSTlxcYi8udGVzdCh0ZXh0KSkgbG9nLndhcm4oY3V0KVxyXG4gICAgICAgIGVsc2UgbG9nLmRlYnVnKGN1dClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcHJvYy5zdGRvdXQ/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLnN0ZGVycj8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Mub24oJ2V4aXQnLCAoY29kZSkgPT4ge1xyXG4gICAgICBsb2cud2FybihgU25vd0x1bWEgXHU5MDAwXHU1MUZBXHU0RTg2XHVGRjA4Y29kZSAke2NvZGV9XHVGRjA5YClcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBwcm9jLm9uKCdlcnJvcicsIChlcnJvcikgPT4ge1xyXG4gICAgICBsb2cud2FybignXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NTFGQVx1OTUxOVx1RkYxQScsIGVycm9yLm1lc3NhZ2UpXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgbG9nLmluZm8oYFx1NURGMlx1NTcyOFx1NTQwRVx1NTNGMFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOHBpZCAke3Byb2MucGlkID8/ICc/J31cdUZGMDlgKVxyXG5cclxuICAgIGZvciAobGV0IHdhaXRlZCA9IDA7IHdhaXRlZCA8IFNUQVJUX1RJTUVPVVQ7IHdhaXRlZCArPSBTVEFSVF9JTlRFUlZBTCkge1xyXG4gICAgICBhd2FpdCBzbGVlcChTVEFSVF9JTlRFUlZBTClcclxuICAgICAgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIGxvZy5pbmZvKGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVERjJcdTU0MkZcdTUyQThcdUZGMDgke3dlYnVpLmJhc2UoKX1cdUZGMDlgKVxyXG4gICAgICAgIC8vIFx1NTIxQVx1NTQyRlx1NTJBOFx1NjVGNlx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NEVBNFx1OEZDN1x1NTNCQlx1NzY4NFx1RkYwQ1x1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVx1NUZDNVx1NjIxMFx1RkYxQlx1NEU0Qlx1NTQwRVx1OTc2Mlx1Njc3Rlx1NUMzMVx1ODBGRFx1NjYzRVx1NzkzQVx1NTFDNlx1Nzg2RVx1NzJCNlx1NjAwMVxyXG4gICAgICAgIHZvaWQgd2VidWkubG9naW4oKS5jYXRjaCgoKSA9PiB7fSlcclxuICAgICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1NURGMlx1NTQyRlx1NTJBOCcgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghYWxpdmUoKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1NDJGXHU1MkE4XHU1NDBFXHU5QTZDXHU0RTBBXHU5MDAwXHU1MUZBXHU0RTg2XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QjQ5XHU0RTg2IDIwIFx1NzlEMlx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOFx1NkNBMVx1OEQ3N1x1Njc2NVx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQyRlx1NTJBOFx1NEUwMFx1NkIyMVx1RkYwOFx1OEZERVx1NzBCOVx1NTkwRFx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQSBQcm9taXNlXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3RhcnRPbmNlKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgIGlmICghcGVuZGluZykge1xyXG4gICAgICBwZW5kaW5nID0gbGF1bmNoKCkuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgcGVuZGluZyA9IG51bGxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBwZW5kaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTRFMERcdTU3MjhcdUZGMDhcdTUyMjRcdTY1QUQgUVEgXHU2NjJGXHU1NDI2XHU4OEFCXHU1MTczXHU2Mzg5XHVGRjFCXHU0RTBEXHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1QjU4XHU1NzI4XHVGRjA4XHU1NDJCXHU2NUUwXHU2NzQzXHU5NjUwXHU2N0U1XHU4QkUyXHVGRjBDXHU5MEEzXHU0RTVGXHU4QkY0XHU2NjBFXHU1QjgzXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkQWxpdmUocGlkOiBudW1iZXIpOiBib29sZWFuIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2Nlc3Mua2lsbChwaWQsIDApXHJcbiAgICAgIHJldHVybiB0cnVlXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAvLyBFU1JDSCA9IFx1OEZEQlx1N0EwQlx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQkVQRVJNID0gXHU4RkRCXHU3QTBCXHU1NzI4XHU0RjQ2XHU2Q0ExXHU2NzQzXHU5NjUwXHVGRjBDXHU0RUNEXHU3MTM2XHU3Qjk3XHU2RDNCXHU3NzQwXHJcbiAgICAgIHJldHVybiAoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlID09PSAnRVBFUk0nXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdUZGMUFcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMDhcdTUzRUFcdThCQjBcdTcyQjZcdTYwMDFcdTdGRkJcdThGNkNcdUZGMENcdTRFMERcdTUyMzdcdTY1RjZcdTk1RjRcdTdFQkZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcnVubmluZyBcdTVGNTNcdTUyNERcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODQgU25vd0x1bWEgXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVjb25jaWxlQXR0YWNoKHJ1bm5pbmc6IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghcnVubmluZykge1xyXG4gICAgICAvLyBTbm93THVtYSBcdTZDQTFcdTRFODZcdUZGMENcdTZDRThcdTUxNjVcdTk2OEZcdTVCODNcdTRFMDBcdThENzdcdTZDQTFcdUZGMUFcdTY1RTdcdTdFRDNcdThCQkFcdTMwMDFcdThGREJcdTdBMEJcdTUzRjdcdTMwMDFcdTVGODVcdTY4MzhcdTVCRjlcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgICAgaWYgKGxhc3RBdHRhY2gub2spIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1NTA1Q1x1NkI2Mlx1RkYwQ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NEUwMFx1NUU3Nlx1NTkzMVx1NjU0OCcpXHJcbiAgICAgIH1cclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1N0IyQ1x1NEUwMFx1OTA1M1x1RkYwOFx1NEUwRFx1OTcwMFx1ODk4MVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYwOVx1RkYxQVx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1OEZDN1x1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTZDQTFcdTRFODZcdUZGMENcdTZDRThcdTUxNjVcdTRFMDBcdTVCOUFcdThEREZcdTc3NDBcdTZDQTFcdTRFODZcclxuICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgIT09IG51bGwgJiYgIXBpZEFsaXZlKGxhc3RJbmplY3RlZFBpZCkpIHtcclxuICAgICAgY29uc3QgcGlkID0gbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gcGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsb2cuaW5mbyhgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3BpZH1cdUZGMDlcdTVERjJcdTkwMDBcdTUxRkFcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjVgKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NUY4NVx1NjgzOFx1NUJGOVx1NzY4NFx1OEZEQlx1N0EwQlx1NEU1Rlx1NkNBMVx1NEU4Nlx1RkYxQVx1NkNBMVx1NjcwOSBob29rIFx1NTNFRlx1NjgzOFx1NUJGOVx1RkYwQ1x1NjI0Qlx1NjdDNFx1NEUwMFx1OEQ3N1x1NEY1Q1x1NUU5RlxyXG4gICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIXBpZEFsaXZlKHBlbmRpbmdWZXJpZnkpKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgLy8gXHU3QjJDXHU0RThDXHU5MDUzXHU5NzAwXHU4OTgxXHU3NjdCXHU1RjU1XHVGRjFBXHU2Q0ExIHRva2VuIFx1NjVGNlx1OERGM1x1OEZDN1x1OEZEQlx1N0EwQlx1NjgzOFx1NUJGOVx1RkYwQ1x1N0VERFx1NEUwRFx1NEUzQVx1NEU4Nlx1NUJGOVx1OEQyNlx1NTNCQlx1NjI1MyAvYXBpL2xvZ2luXHJcbiAgICBpZiAoIXdlYnVpLmhhc1Rva2VuKCkpIHJldHVyblxyXG4gICAgaWYgKERhdGUubm93KCkgLSBsYXN0UmVjb25jaWxlQXQgPCBSRUNPTkNJTEVfSU5URVJWQUwpIHJldHVyblxyXG4gICAgbGFzdFJlY29uY2lsZUF0ID0gRGF0ZS5ub3coKVxyXG4gICAgLy8gXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1MUUwXHU3OUQyXHU1MTg1IGhvb2sgXHU4RkRFXHU2M0E1XHU1M0VGXHU4MEZEXHU4RkQ4XHU2Q0ExXHU1RUZBXHU1OTdEXHVGRjBDXHU4RkQ5XHU2NzFGXHU5NUY0XHU1M0VBXHU4ODY1XHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCBpbkdyYWNlID0gbGFzdEF0dGFjaC5vayAmJiBEYXRlLm5vdygpIC0gbGFzdEF0dGFjaC5hdCA8IFJFQ09OQ0lMRV9HUkFDRVxyXG4gICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICB0cnkge1xyXG4gICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDlcdThGNkVcdTZDQTFcdTU2REVcdThCRERcdUZGMUFcdTRGRERcdTYzMDFcdTczQjBcdTcyQjZcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTUxOERcdTVCRjlcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NjYyRlx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1NzY4NFx1RkYwOFx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1NjIxNlx1NUY4NVx1NjgzOFx1NUJGOVx1NzY4NFx1RkYwOVx1MzAwMlx1NTIyQlx1NEVCQVx1NjI0Qlx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NEUwMFx1NUY4Qlx1NEUwRFx1NzhCMFx1MzAwMlxyXG4gICAgICogQHBhcmFtIGl0ZW0gXHU4RkRCXHU3QTBCXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY2MkYgPSBcdTUzRUZcdTRFRTVcdTYzMDlcdTVCRjlcdThEMjZcdTdFRDNcdThCQkFcdTU5MDRcdTc0MDZcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3Qgb3VycyA9IChpdGVtOiBTbm93THVtYVByb2Nlc3MpOiBib29sZWFuID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgfHwgaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnlcclxuICAgIC8vIFx1OEVBQlx1NEVGRFx1NURGMlx1Nzg2RVx1OEJBNFx1NEUxNFx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQVx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1MzAwMlx1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1N0VERFx1NEUwRFx1ODBGRFx1NzU1OVx1NTcyOCBob29rIFx1NEUwQVx1RkYwOFx1ODlDMVx1NjU4N1x1NEVGNlx1NTkzNFx1NzY4NFx1Nzg2Q1x1N0VBNlx1Njc1Rlx1RkYwOVxyXG4gICAgY29uc3QgaW1wb3N0b3IgPSBsaXN0LmZpbmQoXHJcbiAgICAgIChpdGVtKSA9PiBvdXJzKGl0ZW0pICYmIGl0ZW0uaW5qZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gJycgJiYgaXRlbS51aW4gIT09IGJvdCxcclxuICAgIClcclxuICAgIGlmIChpbXBvc3Rvcikge1xyXG4gICAgICBjb25zdCBwaWQgPSBpbXBvc3Rvci5waWRcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5kb25lID0gKGF3YWl0IHdlYnVpLnVubG9hZChwaWQpKS5va1xyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7cGlkfSBcdTc2ODRcdTZDRThcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICAgIGlmICh1bmRvbmUpIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0ge1xyXG4gICAgICAgICAgYXQ6IERhdGUubm93KCksXHJcbiAgICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgICBtZXNzYWdlOiBgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NURGMlx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NWAsXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgIGxvZy53YXJuKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICAvLyBcdTY0QTRcdTRFMERcdTYzODlcdTVDMzFcdTYzMDlcdTY3MkFcdTYzQTVcdTUxNjVcdTU5MDRcdTc0MDZcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTYzQTVcdTc3NDBcdTY0QTRcdUZGMUFcdTUyMkJcdThCQTlcdTk1MTlcdThCRUZcdThEMjZcdTUzRjdcdTRFMDBcdTc2RjRcdTYzMDJcdTU3MjggaG9vayBcdTRFMEFcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgICAgbG9nLndhcm4oYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTRGNDZcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTU5MzFcdThEMjVcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTkxQ0RcdThCRDVgKVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1M0VBXHU4QkE0XHUzMDBDXHU4RDI2XHU1M0Y3XHU3ODZFXHU4QkE0XHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU3RUREXHU0RTBEXHU1MzQ3XHU3RUE3XHU2MjEwXHU1REYyXHU2M0E1XHU1MTY1XHJcbiAgICBjb25zdCBtaW5lID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gPT09IGJvdClcclxuICAgIC8vIFx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1MzAwMVx1OEZERVx1NjNBNVx1NEU1Rlx1NkI2M1x1NUUzOFx1RkYwQ1x1NTNFQVx1NjYyRiBTbm93THVtYSBcdThGRDhcdTZDQTFcdTYyQTVcdTUxRkFcdThEMjZcdTUzRjdcdUZGMUFcdTRGRERcdTYzMDFcdTVGODVcdTY4MzhcdTVCRjlcdUZGMENcdTY1RTJcdTRFMERcdTUzNDdcdTdFQTdcdTRFNUZcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IHVucmVzb2x2ZWQgPVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmXHJcbiAgICAgIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBpdGVtLnVpbiA9PT0gJycpXHJcbiAgICBpZiAobWluZSkge1xyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBtaW5lLnBpZFxyXG4gICAgICBpZiAoIWxhc3RBdHRhY2gub2spIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICBsb2cuaW5mbyhgXHU1M0QxXHU3M0IwXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU2M0E1XHU1MTY1XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzYClcclxuICAgICAgfVxyXG4gICAgfSBlbHNlIGlmIChsYXN0QXR0YWNoLm9rICYmICFpbkdyYWNlICYmICF1bnJlc29sdmVkKSB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgLy8gaG9vayBcdThGRDhcdTU3MjhcdTc2ODRcdTRGRERcdTc1NTlcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTY0QTRcdTk1MDBcdTY1RjZcdTc1MjhcdUZGMDlcdUZGMENob29rIFx1NkNBMVx1NEU4Nlx1NzY4NFx1NEUyMlx1NjM4OVx1RkYxQlx1NjgzOFx1NUJGOVx1NjI0Qlx1NjdDNFx1NTNFQVx1NTcyOCBob29rIFx1NkNBMVx1NEU4Nlx1NjVGNlx1NEY1Q1x1NUU5RlxyXG4gICAgICBjb25zdCBob29rZWQgPSBsYXN0SW5qZWN0ZWRQaWQgIT09IG51bGwgJiYgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkICYmIGl0ZW0uaW5qZWN0ZWQpXHJcbiAgICAgIGlmICghaG9va2VkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQpKSB7XHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgfVxyXG4gICAgICBsb2cuaW5mbygnXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU1REYyXHU1OTMxXHU2NTQ4XHVGRjA4XHU4RkRCXHU3QTBCXHU0RTBEXHU1NzI4XHU2MjE2IGhvb2sgXHU4OEFCXHU2NEE0XHU5NTAwXHVGRjA5XHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1JylcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICByZXR1cm4gYWxpdmUoKSB8fCAoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSlcclxuICAgIH0sXHJcbiAgICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gcGVuZGluZyAhPT0gbnVsbFxyXG4gICAgfSxcclxuICAgIHN0YXJ0OiBzdGFydE9uY2UsXHJcbiAgICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucHJvY2Vzc2VzKCkudGhlbigobGlzdCkgPT4ge1xyXG4gICAgICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgICAgICByZXR1cm4gbGlzdFxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5yZWZyZXNoUHJvY2VzcyhwaWQpLnRoZW4oKHByb2MpID0+IHtcclxuICAgICAgICBpZiAocHJvYykgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgICAgcmV0dXJuIHByb2NcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICBhc3luYyBhdHRhY2hCb3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBpZiAoIWJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOFx1NkNBMVx1NTg2Qlx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjcnKVxyXG4gICAgICAvLyBcdThCRkJcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTVGQzVcdTk4N0JcdTk3NjBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMUFcdTVCODNcdTZDQTFcdTU3MjhcdThERDFcdTY1RjZcdTUxNDhcdTdFRDlcdTUxRkFcdTY2MEVcdTc4NkVcdTUzOUZcdTU2RTBcdUZGMENcdTUyMkJcdTYyOEEgZmV0Y2ggXHU3Njg0XHU1RTk1XHU1QzQyXHU2MkE1XHU5NTE5XHU3NkY0XHU2M0E1XHU3NTI5XHU3RUQ5XHU0RTNCXHU0RUJBXHJcbiAgICAgIGlmICghKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICBwZW5kaW5nID8gJ1Nub3dMdW1hIFx1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1RkYxQVx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1OEQ3N1x1Njc2NVx1NTE4RFx1NjNBNVx1NTE2NScgOiAnU25vd0x1bWEgXHU2NzJBXHU1NDJGXHU1MkE4XHVGRjFBXHU1MTQ4XHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NTE4RFx1NjNBNVx1NTE2NScsXHJcbiAgICAgICAgKVxyXG4gICAgICB9XHJcbiAgICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgICAgLy8gU25vd0x1bWEgXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHU1M0VBXHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU4OUM5XHU1Rjk3XHUzMDBDXHU4MTBGXHUzMDBEXHU2NUY2XHU2MjREXHU1MjM3XHU2NUIwXHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU1MThEXHU3NjdCXHU1RjU1XHU1NDBFXHU1M0VGXHU4MEZEXHU0RTAwXHU3NkY0XHU3RUQ5XHU2NUU3XHU3Njg0IG51bGxcdTMwMDJcclxuICAgICAgLy8gXHU2Q0ExXHU4QkE0XHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1M0M4XHU2NzA5XHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU2NUY2XHVGRjBDXHU1MTQ4XHU4QkE5XHU2M0E3XHU1MjM2XHU1M0YwXHU5MDEwXHU0RTJBXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHVGRjBDXHU1MThEXHU2MzExXHUzMDAyXHJcbiAgICAgIGlmICghbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90KSAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+ICFpdGVtLnVpbikpIHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgICBsaXN0Lm1hcChhc3luYyAoaXRlbSkgPT4ge1xyXG4gICAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgICAgcmV0dXJuIChhd2FpdCB3ZWJ1aS5yZWZyZXNoUHJvY2VzcyhpdGVtLnBpZCkpID8/IGl0ZW1cclxuICAgICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgfVxyXG4gICAgICAgICAgfSksXHJcbiAgICAgICAgKVxyXG4gICAgICB9XHJcbiAgICAgIGxldCBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsID0gbnVsbFxyXG4gICAgICBsZXQgcmVhc29uID0gJydcclxuICAgICAgaWYgKHR5cGVvZiBwaWQgPT09ICdudW1iZXInICYmIHBpZCA+IDApIHtcclxuICAgICAgICAvLyBcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTYzQTVcdTUxNjVcdUZGMUFcdTUzRUFcdThCQTRcdTc1MjhcdTYyMzdcdTcwQjlcdTc2ODRcdTkwQTNcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdUZGMENcdTRFMERcdTUxOERcdTYzMDlcdTUzRjdcdTkxQ0RcdTY1QjBcdTYzMTFcclxuICAgICAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBpZClcclxuICAgICAgICBpZiAoIWZvdW5kKSByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRCXHU3QTBCICR7cGlkfSBcdTVERjJcdTdFQ0ZcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTUyMzdcdTY1QjBcdTUyMTdcdTg4NjhcdTUxOERcdThCRDVgKVxyXG4gICAgICAgIGlmICghZm91bmQudWluKSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4QkE0XHU0RTBEXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFCXHU1MTQ4XHU3NjdCXHU1RjU1XHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjBDXHU3QjQ5IFNub3dMdW1hIFx1OEJDNlx1NTIyQlx1NTQwRVx1NTE4RFx1OEJENScpXHJcbiAgICAgICAgaWYgKGZvdW5kLnVpbiAhPT0gYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7Zm91bmQudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NTJBOVx1NzQwNlx1NTNGNyAke2JvdH1gKVxyXG4gICAgICAgIHByb2MgPSBmb3VuZFxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIGNvbnN0IHBpY2sgPSBwaWNrQm90UHJvY2VzcyhsaXN0LCBib3QpXHJcbiAgICAgICAgcHJvYyA9IHBpY2sucHJvY1xyXG4gICAgICAgIHJlYXNvbiA9IHBpY2sucmVhc29uXHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFwcm9jKSByZXR1cm4gcmVjb3JkKGZhbHNlLCByZWFzb24pXHJcbiAgICAgIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAvLyBcdTU0MENcdTRFMDBcdTY1RjZcdTk1RjRcdTUzRUFcdTRGRERcdTc1NTlcdTRFMDBcdTRFMkFcdTYzQTVcdTUxNjVcdUZGMUFcdTYzQTVcdTUxNjVcdTUyNERcdTUxNDhcdTY0QTRcdTk1MDBcdTk2NjRcdTc2RUVcdTY4MDdcdThGREJcdTdBMEJcdTU5MTZcdTYyNDBcdTY3MDlcdTVERjJcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcclxuICAgICAgY29uc3Qgc3RhbGUgPSBuZXcgU2V0PG51bWJlcj4oKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgbGlzdCkge1xyXG4gICAgICAgIGlmICgoaXRlbS5pbmplY3RlZCB8fCBpdGVtLmNvbm5lY3RlZCkgJiYgaXRlbS5waWQgIT09IHByb2MucGlkKSBzdGFsZS5hZGQoaXRlbS5waWQpXHJcbiAgICAgIH1cclxuICAgICAgZm9yIChjb25zdCBvbGRQaWQgb2Ygc3RhbGUpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgdW5kb25lID0gYXdhaXQgd2VidWkudW5sb2FkKG9sZFBpZClcclxuICAgICAgICAgIGlmICghdW5kb25lLm9rKSB7XHJcbiAgICAgICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NkNBMVx1NjIxMFx1NTI5Rlx1RkYwOCR7dW5kb25lLm1lc3NhZ2V9XHVGRjA5XHVGRjBDXHU2NzJDXHU2QjIxXHU2Q0ExXHU2NzA5XHU2M0E1XHU1MTY1XHU2NUIwXHU1M0Y3YCxcclxuICAgICAgICAgICAgKVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IG9sZFBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IG9sZFBpZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgICAgbG9nLmluZm8oYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1RkYxQVx1NURGMlx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NWApXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5XHVGRjBDXHU2NzJDXHU2QjIxXHU2Q0ExXHU2NzA5XHU2M0E1XHU1MTY1XHU2NUIwXHU1M0Y3YCxcclxuICAgICAgICAgIClcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKHByb2MuaW5qZWN0ZWQgJiYgcHJvYy5jb25uZWN0ZWQpIHtcclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICAgIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS5sb2FkKHByb2MucGlkKVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChyZXN1bHQub2ssIHJlc3VsdC5vayA/IGBcdTVERjJcdTYzQTVcdTUxNjUgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5YCA6IGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyB1bmxvYWRMYXN0KHBpZD86IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgbGV0IHRhcmdldCA9IHR5cGVvZiBwaWQgPT09ICdudW1iZXInICYmIHBpZCA+IDAgPyBwaWQgOiBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgaWYgKCF0YXJnZXQpIHtcclxuICAgICAgICAvLyBcdTZDQTFcdTY3MDlcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdUZGMDhcdTZCRDRcdTU5ODJcdTY2MkZcdTRFMEFcdTZCMjFcdTRGMUFcdThCRERcdTYzQTVcdTUxNjVcdTc2ODRcdUZGMDlcdUZGMUFcdTYzMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyN0VcdTkwQTNcdTRFMkFcdTVERjJcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgICAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiAoaXRlbS5pbmplY3RlZCB8fCBpdGVtLmNvbm5lY3RlZCkpXHJcbiAgICAgICAgICB0YXJnZXQgPSBmb3VuZD8ucGlkID8/IDBcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCF0YXJnZXQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NkNBMVx1NjcwOVx1NTNFRlx1NjRBNFx1OTUwMFx1NzY4NFx1NjNBNVx1NTE2NVx1RkYxQVx1NTE0OFx1NTcyOFx1N0IyQyAzIFx1NkI2NVx1NjNBNVx1NTE2NVx1NTJBOVx1NzQwNlx1NTNGNycgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLnVubG9hZCh0YXJnZXQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IHRhcmdldCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NURGMlx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgICAgbG9nLmluZm8obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZSB8fCAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1J31gKVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4gcmVzdWx0XHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICByZWNvbmNpbGVBdHRhY2gsXHJcbiAgICBhc3luYyBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBjb25zdCBwZW5kID0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgICBpZiAoU3RyaW5nKHVpbikgPT09IGJvdCkge1xyXG4gICAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU1REYyXHU2ODM4XHU1QkY5XHVGRjFBcGlkICR7cGVuZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU1QzMxXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fWAgfVxyXG4gICAgICAgICAgbG9nLmluZm8obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IHBlbmQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgdW5kb25lID0gKGF3YWl0IHdlYnVpLnVubG9hZChwZW5kKSkub2tcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgbG9nLndhcm4oJ1x1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQScsIChlcnJvciBhcyBFcnJvcikubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgdGFpbCA9IHBlbmQgPT09IG51bGwgPyAnJyA6IHVuZG9uZSA/ICdcdUZGMENcdTVFNzZcdTY0QTRcdTk1MDBcdTRFODZcdTYzQTVcdTUxNjUnIDogYFx1RkYxQnBpZCAke3BlbmR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NjRBNFx1NEUwRFx1NjM4OVx1RkYwQ1x1OTFDRFx1NTQyRlx1OTBBM1x1NEUyQSBRUSBcdTVDMzFcdTZDQTFcdTRFODZgXHJcbiAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREVcdTRFMEFcdTc2ODRcdTY2MkYgJHt1aW4gfHwgJ1x1NjcyQVx1NzdFNVx1NTNGNyd9XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NURGMlx1NjVBRFx1NUYwMFx1NEUwRFx1NzUyOCR7dGFpbH1gKS5va1xyXG4gICAgfSxcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5sb2dpblN0YXRlKClcclxuICAgIH0sXHJcbiAgICBwYXNzd29yZCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNoaWxkLmtpbGwoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIC8vIFx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1RkYxQVx1Nzg2RVx1OEJBNFx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1NzY4NFx1NUMzMVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NjI0RFx1NjU2Mlx1NTA1Q1x1NUI4M1xyXG4gICAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgICBpZiAoIXBpZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEY0Nlx1NEUwRFx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NkNBMVx1NkNENVx1NjZGRlx1NEY2MFx1OTFDRFx1N0Y2RScgfVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTUwNUNcdTRFMERcdTYzODlcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODQgU25vd0x1bWFcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU2NzJDXHU2NzY1XHU1QzMxXHU2Q0ExXHU2NzA5XHJcbiAgICAgIH1cclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKGdlbmVyYXRlUGFzc3dvcmQoKSwgdHJ1ZSlcclxuICAgICAgcmV0dXJuIHN0YXJ0T25jZSgpXHJcbiAgICB9LFxyXG4gICAgaGVhbE1pc3NpbmdQYXNzd29yZCxcclxuICAgIHJlc2V0KCk6IHZvaWQge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgYm90Tmlja25hbWUgPSAnJ1xyXG4gICAgICBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgICAgIGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0EgU25vd0x1bWEgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4JylcclxuICAgIH0sXHJcbiAgICBkaXNwb3NlKCk6IHZvaWQge1xyXG4gICAgICBjb25zdCBwcm9jID0gY2hpbGRcclxuICAgICAgY2hpbGQgPSBudWxsXHJcbiAgICAgIGlmICghcHJvYyB8fCBwcm9jLmV4aXRDb2RlICE9PSBudWxsKSByZXR1cm5cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jLmtpbGwoKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTYzRDJcdTRFRjZcdTY1MzZcdTVDM0VcdUZGMUFcdTVERjJcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWEnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdThGREJcdTdBMEJcdTVERjJcdTdFQ0ZcdTgxRUFcdTVERjFcdTkwMDBcdTUxRkFcdTRFODZcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGdldCBvd25zUHJvY2VzcygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQpXHJcbiAgICB9LFxyXG4gICAgZ2V0IGxhc3RBdHRhY2goKTogQXR0YWNoUmVzdWx0IHtcclxuICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgIH0sXHJcbiAgICBnZXQgYm90Tmlja25hbWUoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGJvdE5pY2tuYW1lXHJcbiAgICB9LFxyXG4gICAgZ2V0IHdlYnVpVXJsKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBgJHt3ZWJ1aS5iYXNlKCl9L2BcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1MzAwMVx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDFcdTZDRThcdTUxNjUgLyBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU1NzI4IDEyNy4wLjAuMTo8d2VidWlQb3J0PiBcdTRFMEFcdTU0OENcdTY3MkNcdTY3M0FcdTc2ODQgU25vd0x1bWEgXHU4QkY0XHU4QkREXHVGRjBDXHU0RTBEXHU3OEIwXHU1QjgzXHU3Njg0XHU3NTI4XHU2MjM3XHU1MzRGXHU4QkFFXHVGRjA4XHU1NDBDXHU2MTBGXHU0RTBFXHU1NDI2XHU3NTMxXHU0RTNCXHU0RUJBXHU1MUIzXHU1QjlBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTY1RjZcdTkwMUFcdThGQzcgU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEIFx1NEVBNFx1N0VEOVx1NUI4M1x1RkYwOVx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTUzRUFcdTdCQTFcdTMwMENcdTYyRkZcdTVCQzZcdTc4MDFcdTYzNjIgdG9rZW5cdTMwMERcdUZGMEN0b2tlbiBcdThGQzdcdTY3MUZcdTYyMTZcdTVCQzZcdTc4MDFcdTUzRDhcdTRFODZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU0RTAwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY4NFx1NzJCNlx1NjAwMVx1RkYwOFx1NUI1N1x1NkJCNVx1ODhDMVx1NTI2QVx1ODFFQSAvYXBpL3Byb2Nlc3Nlc1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUHJvY2VzcyB7XHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMiAqL1xyXG4gIHBpZDogbnVtYmVyXHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTQwRFx1RkYwOFx1NEUwMFx1ODIyQ1x1NjYyRiBRUS5leGVcdUZGMDlcdTMwMDIgKi9cclxuICBuYW1lOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU1REYyXHU3RUNGXHU2MjhBXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCIGhvb2sgXHU0RTBBXHU0RTg2XHUzMDAyICovXHJcbiAgaW5qZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogaG9vayBcdTRFNEJcdTU0MEVcdTc2ODRcdThGREVcdTYzQTVcdTY2MkZcdTU0MjZcdTZCNjNcdTVFMzhcdTMwMDIgKi9cclxuICBjb25uZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU5MUNDXHU3Njg0IFFRIFx1NURGMlx1N0VDRlx1NzY3Qlx1NUY1NVx1MzAwMiAqL1xyXG4gIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NTM5Rlx1NTlDQlx1NzJCNlx1NjAwMVx1NjU4N1x1NUI1N1x1MzAwMiAqL1xyXG4gIHN0YXR1czogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1OTUxOVx1OEJFRlx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGVycm9yOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1NTNGN1x1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1Njc2NVx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIG5pY2tuYW1lOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWlPcHRpb25zIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHVGRjA5XHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NzNCMFx1NTNENlx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWkge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEFcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBiYXNlKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMUJcdTZDQTFcdTVCQzZcdTc4MDEgLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdTRGMUFcdTYyOUJcdTk1MTlcdTMwMDIgKi9cclxuICBsb2dpbigpOiBQcm9taXNlPHN0cmluZz5cclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkRCXHU3QTBCXHU2NjJGXHU1NDI2XHU1NzI4XHVGRjA4XHU4MEZEXHU1NkRFIC9hcGkvc3RhdHVzIFx1NUMzMVx1N0I5N1x1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc3MUZcdTVCOUVcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU2MjRCXHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU2NzA5XHU2NTQ4XHU2NzFGXHU1MTg1XHU3Njg0XHU3NjdCXHU1RjU1IHRva2VuXHVGRjA4XHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4MEZEXHU0RTBEXHU4MEZEXHU2N0U1XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2Q0ExIHRva2VuIFx1NUMzMVx1OERGM1x1OEZDN1x1RkYwQ1x1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGhhc1Rva2VuKCk6IGJvb2xlYW5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTY3MDBcdTY1QjBcdTc2ODRcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1N0VEOVx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NkNFOFx1NTE2NSBob29rXHUzMDAyICovXHJcbiAgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY4NFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NUZEOFx1NjM4OVx1N0YxM1x1NUI1OFx1NzY4NCB0b2tlblx1RkYwOFx1OTFDRFx1NTQyRiBTbm93THVtYSAvIFx1NjUzOVx1NUJDNlx1NzgwMVx1NTQwRVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlc2V0VG9rZW4oKTogdm9pZFxyXG59XHJcblxyXG4vKiogdG9rZW4gXHU2NzA5XHU2NTQ4XHU2NzFGXHVGRjFBMzAgXHU1MjA2XHU5NDlGXHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU2MkZGXHU3NzQwXHU4RkM3XHU2NzFGIHRva2VuIFx1NEUwMFx1NzZGNCA0MDFcdTMwMDIgKi9cclxuY29uc3QgVE9LRU5fVFRMID0gMzAgKiA2MF8wMDBcclxuXHJcbi8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUFcdTU0MENcdTRFMDBcdTVCQzZcdTc4MDFcdTMwMDFcdTUxQjdcdTUzNzRcdTZDQTFcdTUyMzBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblx1RkYwOFx1OTYzMlx1NkI2Mlx1NjI4QVx1NUMxRFx1OEJENVx1NkIyMVx1NjU3MFx1ODAxN1x1NTE0OVx1RkYwOVx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgTG9naW5CbG9jayB7XHJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1NUMwMVx1OTUwMVx1NjVGNlx1NzY4NFx1NUJDNlx1NzgwMVx1RkYxQVx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QzAxXHU5NTAxXHU1MzlGXHU1NkUwXHU1MjA2XHU3QzdCXHVGRjA4XHU0RTBFIFNub3dMdW1hV2ViVWlFcnJvci5jb2RlIFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvZGU6IHN0cmluZ1xyXG4gIC8qKiBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxuICAvKiogXHU4OUUzXHU5NjY0XHU2NUY2XHU5NUY0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFCSW5maW5pdHkgPSBcdTdCNDlcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlbiBcdTYyNERcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICB1bnRpbDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdThDMDNcdTc1MjhcdTU5MzFcdThEMjVcdUZGMUFzdGF0dXMgXHU2NjJGIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjBDY29kZSBcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTc2ODRcdTUyMDZcdTdDN0JcdTMwMDIgKi9cclxuZXhwb3J0IGNsYXNzIFNub3dMdW1hV2ViVWlFcnJvciBleHRlbmRzIEVycm9yIHtcclxuICByZWFkb25seSBzdGF0dXM6IG51bWJlclxyXG4gIHJlYWRvbmx5IGNvZGU6IHN0cmluZ1xyXG5cclxuICAvKipcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5zdGF0dXMgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMDgwID0gXHU2ODM5XHU2NzJDXHU2Q0ExXHU4RkRFXHU0RTBBXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuY29kZSBcdTUyMDZcdTdDN0JcdUZGMUFuby1wYXNzd29yZCAvIG11c3QtY2hhbmdlIC8gdW5hdXRob3JpemVkIC8gbG9ja2VkIC8gc3RhbGUgLyBvZmZsaW5lXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3RydWN0b3IobWVzc2FnZTogc3RyaW5nLCBvcHRpb25zOiB7IHN0YXR1cz86IG51bWJlcjsgY29kZT86IHN0cmluZyB9ID0ge30pIHtcclxuICAgIHN1cGVyKG1lc3NhZ2UpXHJcbiAgICB0aGlzLm5hbWUgPSAnU25vd0x1bWFXZWJVaUVycm9yJ1xyXG4gICAgdGhpcy5zdGF0dXMgPSBvcHRpb25zLnN0YXR1cyA/PyAwXHJcbiAgICB0aGlzLmNvZGUgPSBvcHRpb25zLmNvZGUgPz8gJydcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTRFMkEgL2FwaS9wcm9jZXNzZXMgXHU2NzYxXHU3NkVFXHU4OEMxXHU1MjZBXHU2MjEwXHU5NzYyXHU2NzdGXHU3NTI4XHU3Njg0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBpdGVtIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERVx1NzY4NFx1NTM5Rlx1NTlDQlx1Njc2MVx1NzZFRVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTYyMTYgcGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0b1Byb2Nlc3MoaXRlbTogdW5rbm93bik6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwge1xyXG4gIGlmICghaXRlbSB8fCB0eXBlb2YgaXRlbSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXHJcbiAgY29uc3QgcmF3ID0gaXRlbSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpZCA9IE51bWJlcihyYXcucGlkKSB8fCAwXHJcbiAgaWYgKHBpZCA8PSAwKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGFjY291bnQgPSAocmF3LmFjY291bnQgJiYgdHlwZW9mIHJhdy5hY2NvdW50ID09PSAnb2JqZWN0JyA/IHJhdy5hY2NvdW50IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgLy8gU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU2NUY2XHU1M0VGXHU4MEZEXHU3RUQ5IG51bGwgLyAnJyAvICcwJ1x1RkYxQVx1N0VERlx1NEUwMFx1NjMwOVx1N0E3QVx1NEUzMlx1NTkwNFx1NzQwNlx1RkYwQ1x1NTIyQlx1NUY1M1x1NjIxMFx1NzcxRlx1NUI5RVx1OEQyNlx1NTNGN1xyXG4gIGNvbnN0IHJhd1VpbiA9IFN0cmluZyhhY2NvdW50LnVpbiA/PyByYXcudWluID8/ICcnKS50cmltKClcclxuICByZXR1cm4ge1xyXG4gICAgcGlkLFxyXG4gICAgbmFtZTogdHlwZW9mIHJhdy5uYW1lID09PSAnc3RyaW5nJyA/IHJhdy5uYW1lIDogJycsXHJcbiAgICBpbmplY3RlZDogcmF3LmluamVjdGVkID09PSB0cnVlLFxyXG4gICAgY29ubmVjdGVkOiByYXcuY29ubmVjdGVkID09PSB0cnVlLFxyXG4gICAgbG9nZ2VkSW46IHJhdy5sb2dnZWRJbiA9PT0gdHJ1ZSxcclxuICAgIHN0YXR1czogdHlwZW9mIHJhdy5zdGF0dXMgPT09ICdzdHJpbmcnID8gcmF3LnN0YXR1cyA6ICcnLFxyXG4gICAgZXJyb3I6IHR5cGVvZiByYXcuZXJyb3IgPT09ICdzdHJpbmcnID8gcmF3LmVycm9yIDogJycsXHJcbiAgICB1aW46IHJhd1VpbiA9PT0gJzAnID8gJycgOiByYXdVaW4sXHJcbiAgICBuaWNrbmFtZTogdHlwZW9mIGFjY291bnQubmlja25hbWUgPT09ICdzdHJpbmcnID8gYWNjb3VudC5uaWNrbmFtZSA6ICcnLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU25vd0x1bWFXZWJVaU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1QkEyXHU2MjM3XHU3QUVGXHU1QjlFXHU0RjhCXHVGRjA4dG9rZW4gXHU3RjEzXHU1QjU4XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU25vd0x1bWFXZWJVaShvcHRpb25zOiBTbm93THVtYVdlYlVpT3B0aW9ucyk6IFNub3dMdW1hV2ViVWkge1xyXG4gIGNvbnN0IHsgcG9ydCwgcGFzc3dvcmQgfSA9IG9wdGlvbnNcclxuICBsZXQgdG9rZW4gPSAnJ1xyXG4gIGxldCB0b2tlbkF0ID0gMFxyXG4gIGxldCB0b2tlblBhc3N3b3JkID0gJydcclxuICAvKiogXHU2QjYzXHU1NzI4XHU4RkRCXHU4ODRDXHU3Njg0XHU3NjdCXHU1RjU1XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU1MTcxXHU0RUFCXHU1QjgzXHVGRjBDXHU5MDdGXHU1MTREXHU1NDBDXHU2NUY2XHU2MjUzXHU1OTdEXHU1MUUwXHU2QjIxIC9hcGkvbG9naW5cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgaW5mbGlnaHQ6IFByb21pc2U8c3RyaW5nPiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NjIxNiByZXNldFRva2VuIFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NUMxRFx1OEJENVx1MzAwMiAqL1xyXG4gIGxldCBibG9ja2VkOiBMb2dpbkJsb2NrIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHU1M0VBXHU4QkZCXHU1QjgzXHVGRjBDXHU0RTBEXHU1MThEXHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3Q6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0gPSB7XHJcbiAgICBvazogZmFsc2UsXHJcbiAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTY4MzlcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBodHRwOi8vMTI3LjAuMC4xOjxwb3J0Plx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGJhc2UoKTogc3RyaW5nIHtcclxuICAgIHJldHVybiBgaHR0cDovLzEyNy4wLjAuMToke3BvcnQoKX1gXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgNDI5IFx1NTRDRFx1NUU5NFx1OTFDQ1x1N0I5N1x1NTFGQVx1ODk4MVx1N0I0OVx1NTkxQVx1NUMxMVx1NzlEMlx1RkYxQVx1NEYxOFx1NTE0OCBSZXRyeS1BZnRlclx1RkYwQ1x1NTE3Nlx1NkIyMVx1OEJGQlx1NjNEMFx1NzkzQVx1OTFDQ1x1NzY4NFx1MzAwQ04gXHU3OUQyXHUzMDBEXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlc3BvbnNlIFx1NTkzMVx1OEQyNVx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NjNEMFx1NzkzQVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTFCN1x1NTM3NFx1NzlEMlx1NjU3MFx1RkYwOFx1ODFGM1x1NUMxMSAxXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9ja1NlY29uZHMocmVzcG9uc2U6IFJlc3BvbnNlLCBtZXNzYWdlOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgY29uc3QgaGVhZGVyID0gcmVzcG9uc2UuaGVhZGVycy5nZXQoJ3JldHJ5LWFmdGVyJylcclxuICAgIGlmIChoZWFkZXIpIHtcclxuICAgICAgY29uc3Qgc2Vjb25kcyA9IE51bWJlcihoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoc2Vjb25kcykgJiYgc2Vjb25kcyA+IDApIHJldHVybiBzZWNvbmRzXHJcbiAgICAgIGNvbnN0IGF0ID0gRGF0ZS5wYXJzZShoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoYXQpKSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChhdCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IC8oXFxkKylcXHMqXHU3OUQyLy5leGVjKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gZm91bmQgPyBOdW1iZXIoZm91bmRbMV0pIDogNjBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcwQlx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NzUxRlx1NjU0OFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYwOFx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTc1MUZcdTY1NDhcdTRFMkRcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjdGl2ZUJsb2NrKHB3OiBzdHJpbmcpOiBMb2dpbkJsb2NrIHwgbnVsbCB7XHJcbiAgICBpZiAoIWJsb2NrZWQpIHJldHVybiBudWxsXHJcbiAgICBpZiAoYmxvY2tlZC5wYXNzd29yZCAhPT0gcHcgfHwgRGF0ZS5ub3coKSA+PSBibG9ja2VkLnVudGlsKSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1N0VEM1x1Njc1Rlx1NTQwRVx1NjA2Mlx1NTkwRFx1NjIxMFx1MzAwQ1x1NjcyQVx1NzdFNVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1RkYwQ1x1NTIyQlx1OEJBOVx1OTc2Mlx1Njc3Rlx1NEUwMFx1NzZGNFx1NTA1Q1x1NTcyOFx1OTBBM1x1NTNFNVx1NjVFN1x1NjNEMFx1NzkzQVx1NEUwQVxyXG4gICAgICBpZiAoYmxvY2tlZC5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NzY3Qlx1NUY1NVx1NTFCN1x1NTM3NFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYxQlx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICd1bmtub3duJyB9XHJcbiAgICAgIH1cclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgcmV0dXJuIG51bGxcclxuICAgIH1cclxuICAgIHJldHVybiBibG9ja2VkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTUzRDFcdTRFMDBcdTZCMjFcdTc2N0JcdTVGNTVcdThCRjdcdTZDNDJcdUZGMDhcdTc1MzEgbG9naW4gXHU3Njg0IHNpbmdsZS1mbGlnaHQgXHU1MzA1XHU0RjRGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGRvTG9naW4ocHc6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICByZWdpc3RlclNlY3JldChwdylcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvbG9naW5gLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgICAgaGVhZGVyczogeyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH0sXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkoeyBwYXNzd29yZDogcHcgfSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDE1MDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCBjb2RlOiAnb2ZmbGluZScgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBjb2RlOiAnb2ZmbGluZScgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyB7XHJcbiAgICAgIHN1Y2Nlc3M/OiBib29sZWFuXHJcbiAgICAgIHRva2VuPzogc3RyaW5nXHJcbiAgICAgIG1lc3NhZ2U/OiBzdHJpbmdcclxuICAgICAgbXVzdENoYW5nZVBhc3N3b3JkPzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgaWYgKGJvZHkubXVzdENoYW5nZVBhc3N3b3JkKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NjUzOVx1NEUwMFx1NkIyMVx1NUJDNlx1NzgwMScsIGNvZGU6ICdtdXN0LWNoYW5nZScgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdtdXN0LWNoYW5nZScsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiA0MDMsIGNvZGU6ICdtdXN0LWNoYW5nZScgfSlcclxuICAgIH1cclxuICAgIGlmICghYm9keS5zdWNjZXNzIHx8ICFib2R5LnRva2VuKSB7XHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBib2R5Lm1lc3NhZ2UgfHwgJ1x1NzY3Qlx1NUY1NSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTU5MzFcdThEMjVcdUZGMDhcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdUZGMUZcdUZGMDknXHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NTNFQVx1NUJGOVx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OTY1MFx1NkQ0MVx1RkYxQVx1NjQ5RVx1NEUwQVx1OTY1MFx1NTQwRVx1NUMzMVx1NjMwOVx1NUI4M1x1N0VEOVx1NzY4NFx1NzlEMlx1NjU3MFx1NTFCN1x1NTM3NFx1RkYwQ1x1NjcxRlx1OTVGNFx1N0VERFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHJcbiAgICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQyOSB8fCAvXHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBfHRvbyBtYW55L2kudGVzdChtZXNzYWdlKSkge1xyXG4gICAgICAgIGNvbnN0IHNlY29uZHMgPSBsb2NrU2Vjb25kcyhyZXNwb25zZSwgbWVzc2FnZSlcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHtzZWNvbmRzfSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbG9ja2VkJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogRGF0ZS5ub3coKSArIHNlY29uZHMgKiAxMDAwIH1cclxuICAgICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ2xvY2tlZCcgfSlcclxuICAgICAgfVxyXG4gICAgICAvLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjkgLyBcdTg5ODFcdTZDNDJcdTUxNDhcdTY1MzlcdTVCQzZcdTc4MDFcdThGRDlcdTdDN0JcdTU5MzFcdThEMjVcdTkxQ0RcdThCRDVcdTRFNUZcdTZDQTFcdTc1MjhcdUZGMUFcdTUxQkJcdTdFRDNcdTUyMzBcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlblxyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2UsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAndW5hdXRob3JpemVkJywgbWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAndW5hdXRob3JpemVkJyB9KVxyXG4gICAgfVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoYm9keS50b2tlbilcclxuICAgIHRva2VuID0gYm9keS50b2tlblxyXG4gICAgdG9rZW5BdCA9IERhdGUubm93KClcclxuICAgIHRva2VuUGFzc3dvcmQgPSBwd1xyXG4gICAgYmxvY2tlZCA9IG51bGxcclxuICAgIGxhc3QgPSB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnJywgY29kZTogJycgfVxyXG4gICAgcmV0dXJuIHRva2VuXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMDgzMCBcdTUyMDZcdTk0OUZcdTUxODVcdTU5MERcdTc1MjhcdUZGMUJcdTU0MENcdTRFMDBcdTY1RjZcdTUyM0JcdTUzRUFcdTUzRDFcdTRFMDBcdTZCMjFcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsb2dpbigpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgY29uc3QgcHcgPSBwYXNzd29yZCgpXHJcbiAgICBpZiAodG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcHcgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpIHJldHVybiB0b2tlblxyXG4gICAgaWYgKCFwdykgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcignXHU4RkQ4XHU2Q0ExXHU2MkZGXHU1MjMwIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsIHsgY29kZTogJ25vLXBhc3N3b3JkJyB9KVxyXG4gICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwdylcclxuICAgIGlmIChibG9jaykge1xyXG4gICAgICBjb25zdCB3YWl0ID0gYmxvY2sudW50aWwgPT09IEluZmluaXR5ID8gMCA6IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcgJiYgd2FpdCA/IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgIDogYmxvY2subWVzc2FnZVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgY29kZTogYmxvY2suY29kZSB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFpbmZsaWdodCkge1xyXG4gICAgICBpbmZsaWdodCA9IGRvTG9naW4ocHcpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIGluZmxpZ2h0ID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGluZmxpZ2h0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThDMDNcdTRFMDBcdTRFMkFcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTRGOEJcdTU5ODIgL2FwaS9wcm9jZXNzZXNcdTMwMDJcclxuICAgKiBAcGFyYW0gaW5pdCBcdThCRjdcdTZDNDJcdTUzQzJcdTY1NzBcdTMwMDJcclxuICAgKiBAcGFyYW0gYXV0aCBcdTY2MkZcdTU0MjZcdTVFMjYgdG9rZW5cdUZGMDhcdTc2N0JcdTVGNTVcdTMwMDFcdTcyQjZcdTYwMDFcdTYzQTVcdTUzRTNcdTRFMERcdTk3MDBcdTg5ODFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdTU0Q0RcdTVFOTRcdTRGNTNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhcGk8VD4ocGF0aDogc3RyaW5nLCBpbml0OiB7IG1ldGhvZD86IHN0cmluZzsgYm9keT86IHVua25vd24gfSA9IHt9LCBhdXRoID0gdHJ1ZSk6IFByb21pc2U8VD4ge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoYXV0aCkgaGVhZGVyc1sneC1zbm93bHVtYS10b2tlbiddID0gYXdhaXQgbG9naW4oKVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChiYXNlKCkgKyBwYXRoLCB7XHJcbiAgICAgICAgbWV0aG9kOiBpbml0Lm1ldGhvZCA/PyAnR0VUJyxcclxuICAgICAgICBoZWFkZXJzLFxyXG4gICAgICAgIGJvZHk6IGluaXQuYm9keSA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogSlNPTi5zdHJpbmdpZnkoaW5pdC5ib2R5KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMjAwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIHtcclxuICAgICAgICBjb2RlOiAnb2ZmbGluZScsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMgVCAmIHsgbWVzc2FnZT86IHN0cmluZyB9XHJcbiAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgJiYgYXV0aCkge1xyXG4gICAgICAvLyB0b2tlbiBcdThGQzdcdTY3MUYgLyBTbm93THVtYSBcdTkxQ0RcdTU0MkZcdUZGMUFcdTUzRUFcdTZFMDUgdG9rZW5cdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTgxRUFcdTUyQThcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAnc3RhbGUnIH1cclxuICAgIH1cclxuICAgIGlmICghcmVzcG9uc2Uub2spIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihib2R5Py5tZXNzYWdlIHx8IGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REUgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31gLCB7XHJcbiAgICAgICAgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsXHJcbiAgICAgICAgY29kZTogcmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgPyAndW5hdXRob3JpemVkJyA6ICcnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJvZHlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBiYXNlLFxyXG4gICAgbG9naW4sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTRFMkRcdTc2ODRcdTc5RDJcdTY1NzBcdTg5ODFcdTczQjBcdTdCOTdcdUZGMENcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTYyNERcdTgwRkRcdTc3MEJcdTUyMzBcdTUwMTJcdThCQTFcdTY1RjZcdTU3MjhcdThENzBcclxuICAgICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwYXNzd29yZCgpKVxyXG4gICAgICBpZiAoYmxvY2sgJiYgYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBjb25zdCB3YWl0ID0gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiB7IC4uLmxhc3QgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9zdGF0dXNgLCB7IHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgzMDAwKSB9KVxyXG4gICAgICAgIHJldHVybiByZXNwb25zZS5zdGF0dXMgPiAwXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgaGFzVG9rZW4oKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHBhc3N3b3JkKCkgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IGxpc3Q/OiB1bmtub3duW10gfT4oJy9hcGkvcHJvY2Vzc2VzJylcclxuICAgICAgY29uc3QgbGlzdCA9IEFycmF5LmlzQXJyYXkoYm9keS5saXN0KSA/IGJvZHkubGlzdCA6IFtdXHJcbiAgICAgIHJldHVybiBsaXN0Lm1hcCh0b1Byb2Nlc3MpLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgU25vd0x1bWFQcm9jZXNzID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgICB9LFxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgICAqL1xyXG4gICAgYXN5bmMgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBwcm9jZXNzPzogdW5rbm93biB9PignL2FwaS9wcm9jZXNzZXMvJyArIHBpZCArICcvcmVmcmVzaCcsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSA/IHRvUHJvY2Vzcyhib2R5LnByb2Nlc3MpIDogbnVsbFxyXG4gICAgfSxcclxuICAgIGFzeW5jIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L2xvYWRgLCB7IG1ldGhvZDogJ1BPU1QnIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vdW5sb2FkYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICByZXNldFRva2VuKCk6IHZvaWQge1xyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIHRva2VuQXQgPSAwXHJcbiAgICAgIHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICBsYXN0ID0ge1xyXG4gICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICAgICAgY29kZTogJ3Vua25vd24nLFxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5NzYyXHU2NzdGIEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9sdW1hL2FwaS8qIFx1NzY4NFx1OERFRlx1NzUzMVx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHUzMDAxXHU4OUUzXHU2NzkwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjFCXHJcbi8vIFx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1OEY2Q1x1NTNEMVx1N0VEOSBob3N0L2NvbnRyb2wudHNcdUZGMDhTbm93THVtYSBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMDlcdTRFMEUgc3RvcmUvcnVudGltZS50c1x1RkYwOFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOVx1MzAwMlxyXG4vLyBcdTYyNDBcdTRFRTVcdTUyQTBcdTRFMDBcdTY3NjFcdTY1QjBcdTYzQTVcdTUzRTNcdTY1RjZcdUZGMENcdTUzRUFcdTk3MDBcdTg5ODFcdTU3MjggY29udHJvbCAvIHJ1bnRpbWUgXHU1MkEwXHU0RTAwXHU0RTJBXHU2NUI5XHU2Q0Q1XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IERpc3Bvc2FibGUsIEh0dHBSZXF1ZXN0LCBIdHRwUmVzcG9uc2UsIFdlYlNlcnZlclNlcnZpY2UgfSBmcm9tICcuLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSdW50aW1lIH0gZnJvbSAnLi4vc3RvcmUvcnVudGltZS5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxuICAvKiogXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjA4XHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1IC8gXHU2RTA1XHU5NjY0XHVGRjA5XHUzMDAyICovXHJcbiAgcnVudGltZTogRmVlZFJ1bnRpbWVcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCwgcnVudGltZSB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTZDQTFcdTdFRDlcdTYyMTZcdTRFMERcdTY2MkZcdTZCNjNcdTY1NzRcdTY1NzBcdTVDMzFcdThGRDRcdTU2REUgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3Njg0IHBpZCBcdTYyMTYgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkT2YoYm9keTogdW5rbm93bik6IG51bWJlciB8IHVuZGVmaW5lZCB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCB2YWx1ZSA9IHR5cGVvZiBzcmMucGlkID09PSAnbnVtYmVyJyA/IHNyYy5waWQgOiBOdW1iZXIoc3JjLnBpZClcclxuICAgIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+IDAgPyB2YWx1ZSA6IHVuZGVmaW5lZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU1RTI2XHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwOFx1OERFRlx1NUY4NFx1NUY2Mlx1NTk4MiAvYWNjZXNzLzpjaGF0SWRcdUZGMDlcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiB3ZWJTZXJ2ZXIgXHU1M0VBXHU4QkE0IGV4YWN0IC8gcHJlZml4IFx1NEUyNFx1NzlDRFx1NTMzOVx1OTE0RFx1RkYwQ1x1NEUxNFx1NTI0RFx1N0YwMFx1OERFRlx1NUY4NFx1NEUwRFx1ODBGRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwQ1xyXG4gICAqIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NjMwOVx1NjVFMFx1NjU5Q1x1Njc2MFx1NTI0RFx1N0YwMFx1NkNFOFx1NTE4Q1x1RkYwQ1x1NTE4RFx1ODFFQVx1NURGMVx1NEVDRSBVUkwgXHU1QzNFXHU2QkI1XHU1M0Q2XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdTUyNERcdTdGMDBcdUZGMDhcdTRFMERcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdUZGMENcdTRGOEJcdTU5ODIgL2FjY2Vzc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYwQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1NjYyRlx1ODlFM1x1NzgwMVx1NTQwRVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlUHJlZml4KGJhc2U6IHN0cmluZywgaGFuZGxlcjogKGNoYXRJZDogc3RyaW5nLCByZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xyXG4gICAgY29uc3QgZnVsbCA9IHByZWZpeCArIGJhc2VcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ3ByZWZpeCcsXHJcbiAgICAgICAgICBwYXRoOiBmdWxsLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4ge1xyXG4gICAgICAgICAgICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZEZyb20ocmVxLCBgJHtmdWxsfS9gKVxyXG4gICAgICAgICAgICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxyXG4gICAgICAgICAgICAgIHJldHVybiBoYW5kbGVyKGNoYXRJZCwgcmVxKVxyXG4gICAgICAgICAgICB9KVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke2Jhc2V9LzpjaGF0SWRgLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFVSTCBcdTkxQ0NcdTUzRDZcdTUxRkFcdTUyNERcdTdGMDBcdTU0MEVcdTk3NjJcdTc2ODRcdTRGMUFcdThCREQgaWQgXHU1RTc2XHU4OUUzXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTVCOENcdTY1NzRcdTUyNERcdTdGMDBcdUZGMDhcdTU0MkJcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRGMUFcdThCREQgaWRcdUZGMUJcdThERUZcdTVGODRcdTRFMERcdTUzMzlcdTkxNERcdTYyMTZcdTVDM0VcdTZCQjVcdTRFM0FcdTdBN0FcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNoYXRJZEZyb20ocmVxOiBIdHRwUmVxdWVzdCwgYmFzZTogc3RyaW5nKTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXHJcbiAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChiYXNlKSkgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJlc3QgPSBwYXRoLnNsaWNlKGJhc2UubGVuZ3RoKVxyXG4gICAgaWYgKHJlc3QgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIGRlY29kZVVSSUNvbXBvbmVudChyZXN0KVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiByZXN0XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThCRkJcdTUxOTlcdTVGMDBcdTUxNzNcdUZGMUJcdTk3NUVcdTVFMDNcdTVDMTRcdTUwM0NcdTRFMDBcdTVGOEJcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUFcdTU0MkJcdTU0MDhcdTZDRDVcdTVCNTdcdTZCQjVcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY2Nlc3NQYXRjaChib2R5OiB1bmtub3duKTogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0ge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9ID0ge31cclxuICAgIGlmICh0eXBlb2Ygc3JjLnJlYWQgPT09ICdib29sZWFuJykgcGF0Y2gucmVhZCA9IHNyYy5yZWFkXHJcbiAgICBpZiAodHlwZW9mIHNyYy53cml0ZSA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC53cml0ZSA9IHNyYy53cml0ZVxyXG4gICAgcmV0dXJuIHBhdGNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdUZGMDhcdTUzRDZcdTRFMERcdTUyMzBcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTNDMlx1NjU3MFx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNDMlx1NjU3MFx1NTAzQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHF1ZXJ5VmFsdWUocmVxOiBIdHRwUmVxdWVzdCwgbmFtZTogc3RyaW5nKTogc3RyaW5nIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KG5hbWUpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuICcnXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByb3V0ZSgnL3N0YXR1cycsICgpID0+IGNvbnRyb2wuc3RhdHVzKCkpXHJcblxyXG4gIHJvdXRlKCcvY29uZmlnJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgLy8gR0VUIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYwQ1BPU1QgXHU1QjU4XHU5MTREXHU3RjZFXHVGRjA4XHU1NDJCIHRva2VuXHVGRjBDXHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU4MUVBXHU1REYxXHU3NTI4XHVGRjA5XHJcbiAgICBpZiAocmVxLm1ldGhvZCAhPT0gJ1BPU1QnKSByZXR1cm4gY29udHJvbC5jb25maWcoKVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuc2F2ZShhd2FpdCByZWFkQm9keShyZXEpKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvbG9ncycsIChyZXEpID0+IGNvbnRyb2wubG9ncyhsb2dMaW1pdChyZXEpKSlcclxuXHJcbiAgLy8gXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjFBXHU2RTA1XHU3QTdBXHU5MTREXHU3RjZFXHUzMDAxXHU2NUU1XHU1RkQ3XHU1NDhDXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHUzMDAyXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMENcdTkwN0ZcdTUxNERcdThCRUZcdTg5RTZcclxuICByb3V0ZSgnL3Jlc2V0JywgKHJlcSkgPT4gKHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wucmVzZXQoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFJyB9KSlcclxuXHJcbiAgLy8gXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMUFcdTkwN0ZcdTUxNEQgR0VUIFx1OTg4NFx1NTNENiAvIFx1NjY2RVx1OTAxQVx1OTRGRVx1NjNBNVx1OEJFRlx1ODlFNlx1RkYwQ1x1OTg3QVx1NjI0Qlx1NjUzNlx1N0E4NFx1OERFOFx1N0FEOVx1ODlFNlx1NTNEMVx1OTc2MlxyXG4gIHJvdXRlKCcvbG9ncy9vcGVuJywgKHJlcSkgPT5cclxuICAgIHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wub3BlbkxvZ3NEaXIoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5JyB9LFxyXG4gIClcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9jaGVjaycsIChyZXEpID0+IHtcclxuICAgIGxldCBkaXIgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZGlyID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnZGlyJykgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU2MzA5XHU3QTdBXHU3NkVFXHU1RjU1XHU2OEMwXHU2N0U1XHVGRjA4XHU4RkQ0XHU1NkRFXHUzMDBDXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDBEXHVGRjA5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gY29udHJvbC5jaGVja0RpcihkaXIpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9zdGFydCcsIGFzeW5jICgpID0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGNvbnRyb2wuc25vd2x1bWFTdGFydCgpXHJcbiAgICAvLyBcdTdGNTFcdTUxNzNcdTUyMUFcdThENzdcdTY3NjVcdUZGMUFcdTYyOEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwMFx1NkIyMVx1RkYwOFx1NTkzMVx1OEQyNVx1NEUwRFx1ODk4MVx1N0QyN1x1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1OTFDRFx1OEZERVx1NEYxQVx1NTE4RFx1OEJENVx1RkYwOVx1MzAwMlxyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFxyXG4gICAgLy8gXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcclxuICAgIGlmIChyZXN1bHQub2sgJiYgY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9hdHRhY2gnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hQXR0YWNoKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuICByb3V0ZSgnL3Nub3dsdW1hL3VubG9hZCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFVbmxvYWQocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS90ZXN0LXNlbmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hVGVzdFNlbmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMUFcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgLyBcdTU2REVcdTg4NjVcdThGREJcdTVFQTYgLyBcdTdGM0FcdTUzRTMgLyBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjQgLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL2FjY2VzcycsICgpID0+ICh7IG9rOiB0cnVlLCBvd25lcjogcnVudGltZS5hY2Nlc3Mub3duZXJDaGF0SWQoKSwgY2hhdHM6IHJ1bnRpbWUuYWNjZXNzLmxpc3QoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9iYWNrZmlsbCcsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5ydW50aW1lLmJhY2tmaWxsU3RhdGUoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9nYXBzJywgKHJlcSkgPT4ge1xyXG4gICAgY29uc3QgY2hhdElkID0gcXVlcnlWYWx1ZShyZXEsICdjaGF0SWQnKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGdhcHM6IHJ1bnRpbWUuZ2Fwcy5saXN0KGNoYXRJZCA9PT0gJycgPyB1bmRlZmluZWQgOiBjaGF0SWQpIH1cclxuICB9KVxyXG5cclxuICByb3V0ZVByZWZpeCgnL2FjY2VzcycsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpICE9PSAnUFVUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBVVCBcdTRGRUVcdTY1MzlcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCAuLi5ydW50aW1lLnNldEFjY2VzcyhjaGF0SWQsIGFjY2Vzc1BhdGNoKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSB9XHJcbiAgfSlcclxuXHJcbiAgLy8gXHU1MjREXHU3QUVGXHU0RjFBXHU1MTQ4XHU1MDVBXHU0RThDXHU2QjIxXHU3ODZFXHU4QkE0XHVGRjBDXHU0RjQ2XHU1NDBFXHU3QUVGXHU0RTBEXHU0RjlEXHU4RDU2XHU1QjgzXHVGRjFBXHU3NkY0XHU2M0E1XHU4QzAzXHU0RTVGXHU2MjY3XHU4ODRDXHVGRjBDYXVkaXQgXHU5MUNDXHU3MTY3XHU2ODM3XHU3NTU5XHU3NUQ1XHJcbiAgcm91dGVQcmVmaXgoJy9mZWVkJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdERUxFVEUnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggREVMRVRFIFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RScgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIC4uLihhd2FpdCBydW50aW1lLnJlbW92ZUNoYXQoY2hhdElkLCAnYXBpJykpIH1cclxuICB9KVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4XHU3QjJDIDAgXHU2QjY1XHVGRjA5XHVGRjFBXHU4RkRFIFNub3dMdW1hIFx1NzY4NFx1NkI2M1x1NTQxMSBXU1x1RkYwQ1x1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4vL1xyXG4vLyBcdTgwNENcdThEMjNcdTUyM0JcdTYxMEZcdTY1MzZcdTdBODRcdUZGMUFcclxuLy8gICAtIFx1NTNFQVx1OEQxRlx1OEQyM1x1MzAwQ1x1OEZERVx1NjNBNSBcdTIxOTIgXHU2NTM2XHU0RThCXHU0RUY2IFx1MjE5MiBcdTU2REVcdThDMDMgb25FdmVudFx1MzAwRFx1RkYwQ1x1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOFx1OTBBM1x1NjYyRiBzdG9yZS9pbmdyZXNzLnRzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU2NUFEXHU3RUJGXHU4MUVBXHU1MkE4XHU5MUNEXHU4RkRFXHVGRjFBXHU2MzA3XHU2NTcwXHU5MDAwXHU5MDdGXHVGRjA4XHU5RUQ4XHU4QkE0IDVzIFx1OEQ3N1x1NkI2NVx1MzAwMTYwcyBcdTVDMDFcdTk4NzZcdUZGMDlcdUZGMENcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkIgZW5kcG9pbnRcdUZGMENcclxuLy8gICAgIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMUJcclxuLy8gICAtIFx1MzAwQ1x1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDNyBcdTIxOTIgXHU2Mzg5XHU3RUJGIFx1MjE5MiBcdTUxOERcdThGREVcdTRFMEFcdTMwMERcdTg5QzZcdTRFM0FcdTY1QURcdTdFQkZcdTdBOTdcdTUzRTNcdUZGMENcdTU2REVcdThDMDMgb25SZWNvbm5lY3QoeyBmcm9tLCB0byB9KVx1RkYwQ1xyXG4vLyAgICAgXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTgxRUFcdTVERjFcdTRFMERcdTc3RTVcdTkwNTMgZmVlZCBcdTRFMEVcdTU2REVcdTg4NjVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1OEJFNVx1NEU4Qlx1NEVGNlx1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwQ1xyXG4vLyAgICAgXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHUyMDE0XHUyMDE0XHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3Njg0XHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHVGRjFCXHJcbi8vICAgLSBvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU5MEZEXHU0RUU1XHUzMDBDXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHUzMDBEXHU0RTNBXHU1MjREXHU2M0QwXHVGRjA4XHU5MTREXHU0RTg2IGV4cGVjdFVpbiBcdTY1RjZcdTRFRTVcdTdCMkNcdTRFMDBcdTY3NjFcclxuLy8gICAgIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHU0RTNBXHU1MUM2XHVGRjA5XHVGRjFBXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHVGRjBDXHU0RTBBXHU1QzQyXHU3RUREXHU0RTBEXHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1NUMzMVx1N0VFQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NEUxNFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgLyoqIG9uUmVhZHkgXHU2NjJGXHU1NDI2XHU1REYyXHU4OUU2XHU1M0QxXHU4RkM3XHVGRjFBXHU4OUU2XHU1M0QxXHU4RkM3XHU0RTRCXHU1NDBFXHVGRjBDXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU2MjREXHU3Qjk3IG9uUmVjb25uZWN0XHVGRjA4XHU4MDBDXHU0RTBEXHU2NjJGXHU3QjJDXHU0RTAwXHU2QjIxXHU1QzMxXHU3RUVBXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGV2ZXJSZWFkeSA9IGZhbHNlXHJcbiAgbGV0IHdhcm5lZE5vVXJsID0gZmFsc2VcclxuICBsZXQgY29uc2VjdXRpdmVGYWlscyA9IDBcclxuICBsZXQgbG9vcERvbmU6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMUJudWxsIFx1ODg2OFx1NzkzQVx1NUY1M1x1NTI0RFx1NTcyOFx1N0VCRlx1NjIxNlx1NEVDRVx1NkNBMVx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMiAqL1xyXG4gIGxldCBkaXNjb25uZWN0ZWRBdDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHVGRjFCXHU3NjdCXHU5NTE5XHU1M0Y3XHU2NUY2XHU4OTgxXHU0RUNFXHU2RDg4XHU2MDZGXHU1NkRFXHU4QzAzXHU5MUNDXHU2MjhBXHU1QjgzXHU1MTczXHU2Mzg5XHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IFJhd1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgLyoqIHN0b3AgXHU2NUY2XHU2NTNFXHU4ODRDXHU2MjQwXHU2NzA5XHU1NzI4XHU3QjQ5XHU3Njg0XHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHUzMDAyICovXHJcbiAgbGV0IHJlbGVhc2U6ICgpID0+IHZvaWQgPSAoKSA9PiB7fVxyXG4gIGNvbnN0IHN0b3BTaWduYWwgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgcmVsZWFzZSA9IHJlc29sdmVcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTdCNDlcdTVGODVcdUZGMENcdTRGNDYgc3RvcCBcdTRGMThcdTUxNDhcdUZGMUFcdTUwNUNcdTVCQTJcdTYyMzdcdTdBRUZcdTRFMERcdTVGQzVcdTdCNDlcdTVCOENcdTkwMDBcdTkwN0ZcdTMwMDJcclxuICAgKiBAcGFyYW0gbXMgXHU2NzJDXHU2NzY1XHU4OTgxXHU3QjQ5XHU1OTFBXHU0RTQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gd2FpdE9yU3RvcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBhd2FpdCBQcm9taXNlLnJhY2UoW3dhaXQobXMpLCBzdG9wU2lnbmFsXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NjNBOFx1OTAwMVx1RkYxQUpTT04gXHUyMTkyIFx1NEU4Qlx1NEVGNiBcdTIxOTIgb25FdmVudFx1MzAwMlx1OTc1RSBKU09OXHUzMDAxXHU5NzVFXHU0RThCXHU0RUY2XHUzMDAxXHU3NjdCXHU5NTE5XHU1M0Y3XHU5MEZEXHU1QzMxXHU1NzMwXHU0RTIyXHU1RjAzXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU0RTAwXHU1RTI3XHU1MzlGXHU2NTg3XHVGRjA4XHU1M0VBXHU1M0VGXHU4MEZEXHU2NjJGXHU2NTg3XHU2NzJDXHU1RTI3XHVGRjBDXHU0RThDXHU4RkRCXHU1MjM2XHU1RTI3XHU3NkY0XHU2M0E1XHU0RTIyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkU1XHU0RThCXHU0RUY2XHU2NjJGXHU1NDI2XHU4QkMxXHU2NjBFXHU0RTg2XHU3NjdCXHU1RjU1XHU1M0Y3XHU2QjYzXHU3ODZFXHVGRjA4c2VsZl9pZCBcdTRFMEVcdTY3MUZcdTY3MUJcdTRFMDBcdTgxRjRcdUZGMDlcdTIwMTRcdTIwMTRvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU3Njg0XHU4OUU2XHU1M0QxXHU0RjlEXHU2MzZFXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlTWVzc2FnZShkYXRhOiB1bmtub3duKTogYm9vbGVhbiB7XHJcbiAgICBpZiAodHlwZW9mIGRhdGEgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuICAgIGxldCBwYXJzZWQ6IHVua25vd25cclxuICAgIHRyeSB7XHJcbiAgICAgIHBhcnNlZCA9IEpTT04ucGFyc2UoZGF0YSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBsb2c/Lndhcm4oJ09uZUJvdCBcdTYzQThcdTY3NjVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTlx1RkYwQ1x1NURGMlx1NEUyMlx1NUYwMycpXHJcbiAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgfVxyXG4gICAgaWYgKHBhcnNlZCA9PT0gbnVsbCB8fCB0eXBlb2YgcGFyc2VkICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgZXYgPSBwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIC8vIGVjaG8gXHU2NjJGIFdTIFx1NTJBOFx1NEY1Q1x1NTRDRFx1NUU5NFx1RkYwOFx1NUMwNlx1Njc2NVx1NTcyOCBXUyBcdTRFMEFcdThDMDNcdTUyQThcdTRGNUNcdTYyNERcdTY3MDlcdUZGMDlcdUZGMENcdTRFMERcdTY2MkZcdTRFOEJcdTRFRjZcclxuICAgIGlmICh0eXBlb2YgZXYuZWNobyA9PT0gJ3N0cmluZycgJiYgZXYuZWNobyAhPT0gJycpIHJldHVybiBmYWxzZVxyXG4gICAgaWYgKHR5cGVvZiBldi5wb3N0X3R5cGUgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuXHJcbiAgICBjb25zdCBleHBlY3RlZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpXHJcbiAgICBjb25zdCBzZWxmID0gZXYuc2VsZl9pZFxyXG4gICAgaWYgKGV4cGVjdGVkICE9PSAnJyAmJiBzZWxmICE9PSB1bmRlZmluZWQgJiYgc2VsZiAhPT0gbnVsbCAmJiBTdHJpbmcoc2VsZikgIT09IGV4cGVjdGVkKSB7XHJcbiAgICAgIGxvZz8uZXJyb3IoYE9uZUJvdCBcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZD0ke1N0cmluZyhzZWxmKX1cdUZGMENcdTY3MUZcdTY3MUIgJHtleHBlY3RlZH1cdTMwMDJcdTY1QURcdTVGMDBcdThGREVcdTYzQTVcdTVFNzZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZgKVxyXG4gICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgY29uc2VjdXRpdmVGYWlscyA9IDk5XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gZmFsc2VcclxuICAgIH1cclxuICAgIG9wdGlvbnMub25FdmVudChldiBhcyBPbmVib3RFdmVudClcclxuICAgIC8vIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NFx1NTIyNFx1NjM2RVx1RkYxQVx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUUwXHU5NzAwXHU2ODM4XHU1QkY5XHVGRjFCXHU5MTREXHU0RTg2XHU1QzMxXHU4OTgxXHU2NzA5XHU0RTAwXHU2NzYxIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHJcbiAgICAvLyBcdUZGMDhcdTZDQTFcdTVFMjYgc2VsZl9pZCBcdTc2ODRcdTRFOEJcdTRFRjZcdTcxNjdcdTVFMzhcdTYyOTVcdTdFRDkgb25FdmVudFx1RkYwQ1x1NEY0Nlx1OEJDMVx1NjYwRVx1NEUwRFx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1RkYwQ1x1NUMzMVx1N0VFQVx1N0VFN1x1N0VFRFx1N0I0OVx1RkYwOVxyXG4gICAgcmV0dXJuIGV4cGVjdGVkID09PSAnJyB8fCAoc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuICAgICAgLyoqIFx1NjcyQ1x1NkIyMVx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NURGMlx1OTAxQVx1OEZDN1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYwOFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU5MDFBXHU4RkM3XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxldCB2ZXJpZmllZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpID09PSAnJ1xyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1RkYwOFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjI0RFx1N0I5N1x1RkYwOVx1RkYxQVx1OTk5Nlx1NkIyMVx1ODlFNlx1NTNEMSBvblJlYWR5XHVGRjFCXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUU2XHU1M0QxIG9uUmVjb25uZWN0XHUzMDAyXHJcbiAgICAgICAqIFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NTI0RFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1RkYwQ1x1NEUwQVx1NUM0Mlx1NEUwRFx1OEJFNVx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgbWFya1JlYWR5ID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJSZWFkeSkge1xyXG4gICAgICAgICAgZXZlclJlYWR5ID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlYWR5Py4oKVxyXG4gICAgICAgICAgcmV0dXJuXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGZyb20gPSBkaXNjb25uZWN0ZWRBdFxyXG4gICAgICAgIGlmIChmcm9tICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICBvcHRpb25zLm9uUmVjb25uZWN0Py4oeyBmcm9tLCB0bzogYXQgfSlcclxuICAgICAgICB9XHJcbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIC8vIFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU2NUUwXHU0RUNFXHU2ODM4XHU1QkY5XHVGRjBDXHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU1QzMxXHU3RUVBXHVGRjFCXHU5MTREXHU0RTg2XHU1QzMxXHU3QjQ5XHU3QjJDXHU0RTAwXHU2NzYxIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHJcbiAgICAgICAgaWYgKHZlcmlmaWVkKSBtYXJrUmVhZHkoKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdtZXNzYWdlJywgKGV2ZW50KSA9PiB7XHJcbiAgICAgICAgaWYgKCFvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIC8vIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1NEU4Qlx1NEVGNlx1NjI0RFx1ODlFNlx1NTNEMVx1NUMzMVx1N0VFQVx1RkYxQlx1NzY3Qlx1OTUxOVx1NTNGN1x1RkYwOFx1NjgzOFx1NUJGOVx1NEUwRFx1OTAxQVx1OEZDN1x1RkYwOVx1NTcyOCBoYW5kbGVNZXNzYWdlIFx1OTFDQ1x1NjVBRFx1NUYwMFxyXG4gICAgICAgIGlmIChoYW5kbGVNZXNzYWdlKGV2ZW50LmRhdGEpICYmICF2ZXJpZmllZCkge1xyXG4gICAgICAgICAgdmVyaWZpZWQgPSB0cnVlXHJcbiAgICAgICAgICBtYXJrUmVhZHkoKVxyXG4gICAgICAgIH1cclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignZXJyb3InLCAoKSA9PiB7XHJcbiAgICAgICAgaWYgKG9wZW5lZCkgcmV0dXJuXHJcbiAgICAgICAgbG9nPy53YXJuKGBPbmVCb3QgV1MgXHU4RkRFXHU0RTBEXHU0RTBBXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1cdUZGMDhcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTkxQ0RcdThCRDVcdUZGMDlgKVxyXG4gICAgICAgIC8vIFx1NjNFMVx1NjI0Qlx1ODhBQlx1NjJEMlx1RkYwOHRva2VuIFx1NEUwRFx1NUJGOVx1RkYwOVx1NjVGNlx1NjcwOVx1NzY4NFx1NUI5RVx1NzNCMFx1NTNFQVx1NTNEMSBlcnJvciBcdTRFMERcdTUzRDEgY2xvc2VcdUZGMUFcclxuICAgICAgICAvLyBcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTcxNjdcdTVFMzhcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMENcdTUyMkJcdTU3MjhcdThGRDlcdTY3NjFcdTZCN0JcdThGREVcdTYzQTVcdTRFMEFcdTVFNzJcdTdCNDlcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgc29jay5jbG9zZSgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTZCN0JcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgICAgZmluaXNoKClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignY2xvc2UnLCAoKSA9PiB7XHJcbiAgICAgICAgaWYgKG9wZW5lZCkge1xyXG4gICAgICAgICAgb3BlbmVkID0gZmFsc2VcclxuICAgICAgICAgIGNvbm5lY3RlZCA9IGZhbHNlXHJcbiAgICAgICAgICBkaXNjb25uZWN0ZWRBdCA9IG5vdygpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGNvbnNlY3V0aXZlRmFpbHMgKz0gMVxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgLy8gXHU1MDVDXHU2NzNBXHU1MTVDXHU1RTk1XHVGRjFBXHU2N0QwXHU0RTlCXHU1OTMxXHU4RDI1XHU4REVGXHU1Rjg0XHVGRjA4XHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHU1NDBFXHU4RkRFXHU2M0E1XHU4OEFCXHU2MzkwXHU2NUFEXHVGRjA5XHU0RTBEXHU0RkREXHU4QkMxXHU4OUU2XHU1M0QxIGNsb3NlXHVGRjBDXHJcbiAgICAgIC8vIFx1N0I0OVx1NUI4M1x1NUMzMVx1N0I0OVx1NjIxMFx1NEU4Nlx1NjMwMlx1NkI3Qlx1MjAxNFx1MjAxNHN0b3AgXHU2NUY2XHU0RTNCXHU1MkE4XHU2NTM2XHU1QzNFXHVGRjBDXHU4QkE5XHU0RTNCXHU1RkFBXHU3M0FGXHU4MEZEXHU5MDAwXHU1MUZBXHJcbiAgICAgIHZvaWQgc3RvcFNpZ25hbC50aGVuKCgpID0+IHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgc29jay5jbG9zZSgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgICB9XHJcbiAgICAgICAgZmluaXNoKClcclxuICAgICAgfSlcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFM0JcdTVGQUFcdTczQUZcdUZGMUFcdThCRkJcdTU3MzBcdTU3NDAgXHUyMTkyIFx1OEZERSBcdTIxOTIgXHU3QjQ5XHU1QjgzXHU2NUFEIFx1MjE5MiBcdTkwMDBcdTkwN0YgXHUyMTkyIFx1NTE4RFx1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvb3AobWFrZTogU29ja2V0RmFjdG9yeSk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgd2hpbGUgKCFzdG9wcGVkKSB7XHJcbiAgICAgIGNvbnN0IHRhcmdldCA9IG9wdGlvbnMuZW5kcG9pbnQoKVxyXG4gICAgICBpZiAoIXRhcmdldC53c1VybCkge1xyXG4gICAgICAgIGlmICghd2FybmVkTm9VcmwpIHtcclxuICAgICAgICAgIHdhcm5lZE5vVXJsID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy53YXJuKCdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1RkYxQVx1NjY4Mlx1NjVGNlx1NjUzNlx1NEUwRFx1NTIzMFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1RkYwQ1x1OTE0RFx1N0Y2RVx1NjUzOVx1NTk3RFx1NTQwRVx1NEYxQVx1ODFFQVx1NTJBOFx1NjNBNVx1NEUwQScpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGF3YWl0IHdhaXRPclN0b3AocHJvYmVNcylcclxuICAgICAgICBjb250aW51ZVxyXG4gICAgICB9XHJcbiAgICAgIHdhcm5lZE5vVXJsID0gZmFsc2VcclxuICAgICAgYXR0ZW1wdHMgKz0gMVxyXG4gICAgICBhd2FpdCBjb25uZWN0T25jZShtYWtlLCB0YXJnZXQpXHJcbiAgICAgIGlmIChzdG9wcGVkKSBicmVha1xyXG4gICAgICBjb25zdCBiYWNrb2ZmID0gTWF0aC5taW4ocmV0cnlNYXhNcywgcmV0cnlCYXNlTXMgKiAyICoqIE1hdGgubWluKGNvbnNlY3V0aXZlRmFpbHMsIDMwKSlcclxuICAgICAgYXdhaXQgd2FpdE9yU3RvcChiYWNrb2ZmKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICBpZiAoc3RhcnRlZCkgcmV0dXJuXHJcbiAgICAgIHN0YXJ0ZWQgPSB0cnVlXHJcbiAgICAgIGlmIChmYWN0b3J5ID09PSBudWxsKSB7XHJcbiAgICAgICAgbG9nPy5lcnJvcignXHU1RjUzXHU1MjREIE5vZGUgXHU2Q0ExXHU2NzA5IFdlYlNvY2tldCBcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMENPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHU0RTBEXHU1M0VGXHU3NTI4XHVGRjA4XHU5NzAwXHU4OTgxIE5vZGUgXHUyMjY1IDIyXHVGRjA5JylcclxuICAgICAgICByZXR1cm5cclxuICAgICAgfVxyXG4gICAgICBsb29wRG9uZSA9IGxvb3AoZmFjdG9yeSlcclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgc3RvcCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgc3RvcHBlZCA9IHRydWVcclxuICAgICAgcmVsZWFzZSgpXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgfVxyXG4gICAgICBhd2FpdCBsb29wRG9uZVxyXG4gICAgfSxcclxuXHJcbiAgICBzdGF0ZSgpOiB7IGNvbm5lY3RlZDogYm9vbGVhbjsgYXR0ZW1wdHM6IG51bWJlciB9IHtcclxuICAgICAgcmV0dXJuIHsgY29ubmVjdGVkLCBhdHRlbXB0cyB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IFx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1NTJBOFx1NEY1Q1x1NEUwRVx1NUY1Mlx1NEUwMFx1NTMxNlxuLy9cbi8vIFx1NjcyQ1x1NUM0Mlx1NTNFQVx1NTA1QVx1NEUyNFx1NEVGNlx1NEU4Qlx1RkYxQVx1OEMwM1x1NEUwMFx1NkIyMSBnZXRfZ3JvdXBfbXNnX2hpc3RvcnkgLyBnZXRfZnJpZW5kX21zZ19oaXN0b3J5XHVGRjBDXHU2MjhBXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIEZlZWRSZWNvcmRcdTMwMDJcbi8vIFx1NEUwRFx1NTA1QVx1OTFDRFx1OEJENVx1MzAwMVx1NEUwRFx1NTA1QVx1OTY1MFx1NkQ0MVx1MzAwMVx1NEUwRFx1NTA1QVx1N0I1Nlx1NzU2NVx1MjAxNFx1MjAxNFx1NjM5Mlx1OTYxRlx1NEUwRVx1OTg4NFx1N0I5N1x1NTcyOCBzdG9yZS9iYWNrZmlsbC50c1x1MzAwMlxuLy9cbi8vIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTZERVx1ODg2NVx1NTE3MVx1NzUyOCB0b0ZlZWRSZWNvcmRcdUZGMENcdTRGRERcdThCQzFcdTRFMjRcdThGQjlcdTUxOTlcdTUxRkFcdTY3NjVcdTc2ODRcdTVFNDJcdTdCNDlcdTk1MkVcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDhcdTg5QzFcdTMwMEFRUVx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuM1x1RkYwOVx1MzAwMlxuLy8gXHU3RkZCXHU5ODc1XHU1M0MyXHU2NTcwXHU3NTI4IG1lc3NhZ2Vfc2VxXHVGRjA4XHU4QkJFXHU4QkExXHU2NTg3XHU2ODYzXHU2ODA3XHU0RTg2XHUzMDBDXHU1RkM1XHU5ODdCXHU3NzFGXHU2NzNBXHU5QThDXHU4QkMxXHUzMDBEXHVGRjFCXHU3RjUxXHU1MTczXHU0RTBEXHU2NTJGXHU2MzAxXHU2NUY2XHU1M0VBXHU4MEZEXHU1M0Q2XHU2NzAwXHU4RkQxIE4gXHU2NzYxXHU5NzYwIG1pZCBcdTU0N0RcdTRFMkRcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vc3RvcmUvdHlwZXMuanMnXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBlcnJvckRldGFpbCwgZmFpbFRleHQgfSBmcm9tICcuL2FjdGlvbi5qcydcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTAwXHU2NzYxXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjFBT25lQm90IHYxMSBcdTZEODhcdTYwNkZcdTRFOEJcdTRFRjZcdTUzQkJcdTYzODlcdTYzQThcdTkwMDFcdTU5MTZcdTU4RjNcdTU0MEVcdTc2ODRcdTVGNjJcdTcyQjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU1zZyB7XG4gIC8qKiBRUSBcdTZEODhcdTYwNkYgaWRcdUZGMENcdTVFNDJcdTdCNDlcdTRFM0JcdTk1MkVcdTk5OTZcdTkwMDlcdTMwMDIgKi9cbiAgbWVzc2FnZV9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogU25vd0x1bWEgXHU1M0U2XHU3RUQ5XHU3Njg0XHU3NzFGXHU1QjlFXHU2RDg4XHU2MDZGIGlkXHVGRjBDbWVzc2FnZV9pZCBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgcmVhbF9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogT25lQm90IG1lc3NhZ2Vfc2VxXHVGRjBDXHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHUzMDAyICovXG4gIG1lc3NhZ2Vfc2VxPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTRFMkFcdTUyMkJcdTVCOUVcdTczQjBcdTdFRDlcdTZCRUJcdTc5RDJcdUZGMEN0b0ZlZWRSZWNvcmQgXHU0RjFBXHU1MjI0XHU2NUFEXHVGRjA5XHUzMDAyICovXG4gIHRpbWU/OiBudW1iZXJcbiAgLyoqIGdyb3VwIC8gcHJpdmF0ZVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NjNBNVx1NTNFM1x1OTFDQ1x1NTNFRlx1ODBGRFx1NEUwRFx1N0VEOVx1RkYwQ1x1NjMwOVx1OEJGN1x1NkM0Mlx1NzY4NFx1NEYxQVx1OEJERFx1N0M3Qlx1NTc4Qlx1ODk4Nlx1NzZENlx1MzAwMiAqL1xuICBtZXNzYWdlX3R5cGU/OiBzdHJpbmdcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNSBRUSBcdTUzRjdcdUZGMDhzZW5kZXIgXHU5MUNDXHU0RTVGXHU1M0VGXHU4MEZEXHU2NzA5XHVGRjA5XHUzMDAyICovXG4gIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcbiAgLyoqIFx1N0ZBNFx1NTNGN1x1RkYwQ1x1NzlDMVx1ODA0QVx1NkNBMVx1NjcwOVx1MzAwMiAqL1xuICBncm91cF9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjBDXHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1MzAwMiAqL1xuICBtZXNzYWdlPzogdW5rbm93blxuICAvKiogXHU1MzlGXHU1OUNCIENRIFx1NzgwMVx1NjU4N1x1NjcyQ1x1RkYwQ21lc3NhZ2UgXHU3RjNBXHU1OTMxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXG4gIHJhd19tZXNzYWdlPzogc3RyaW5nXG4gIC8qKiBcdTUzRDFcdTkwMDFcdTgwMDVcdTRGRTFcdTYwNkZcdTMwMDIgKi9cbiAgc2VuZGVyPzoge1xuICAgIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcbiAgICBuaWNrbmFtZT86IHN0cmluZ1xuICAgIGNhcmQ/OiBzdHJpbmdcbiAgICByb2xlPzogc3RyaW5nXG4gIH1cbn1cblxuLyoqIFx1NjJDOVx1NTM4Nlx1NTNGMlx1NjVGNlx1NzY4NFx1NTNFRlx1OTAwOVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5T3B0aW9ucyB7XG4gIC8qKiBcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMUFcdTRFQ0VcdThGRDlcdTRFMkEgc2VxIFx1NUY4MFx1NTZERVx1NTNENlx1RkYxQlx1NEUwRFx1NEYyMCA9IFx1NTNENlx1NjcwMFx1OEZEMVx1NEUwMFx1OTg3NVx1MzAwMiAqL1xuICBzZXE/OiBudW1iZXJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBjb3VudD86IG51bWJlclxuICAvKiogXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDggXHU3OUQyXHUzMDAyICovXG4gIHRpbWVvdXRNcz86IG51bWJlclxufVxuXG4vKiogXHU1RjUyXHU0RTAwXHU1MzE2XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU2NUY2XHU3NTI4XHU1MjMwXHU3Njg0XHU1OTE2XHU5MEU4XHU0RkUxXHU2MDZGXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE5vcm1hbGl6ZU9wdGlvbnMge1xuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1RkYwQ1x1NEU1Rlx1NzUyOFx1Njc2NVx1NTNCQlx1NjM4OVx1NUJGOVx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBAIFx1NjU4N1x1NjcyQ1x1MzAwMiAqL1xuICBzZWxmVWluPzogc3RyaW5nXG59XG5cbi8qKlxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU5NzVFXHU2NTcwXHU1QjU3XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG51bWJlck9yTnVsbCh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xuICBjb25zdCBwYXJzZWQgPVxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUudHJpbSgpICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUocGFyc2VkKSA/IHBhcnNlZCA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTc5RDJcdTdFQTcgLyBcdTZCRUJcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdTdFREZcdTRFMDBcdTYyMTBcdTZCRUJcdTc5RDJcdUZGMUJcdTdGM0FcdTY1RjZcdTk1RjRcdThGRDRcdTU2REUgMFx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NjMwOVx1MzAwQ1x1NjcyQVx1NzdFNVx1NjVGNlx1OTVGNFx1MzAwRFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHRpbWUgXHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0IHRpbWUgXHU1QjU3XHU2QkI1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdG9NaWxsaXModGltZTogdW5rbm93bik6IG51bWJlciB7XG4gIGNvbnN0IHZhbHVlID0gbnVtYmVyT3JOdWxsKHRpbWUpXG4gIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA8PSAwKSByZXR1cm4gMFxuICByZXR1cm4gTWF0aC5yb3VuZCh2YWx1ZSA+IDFlMTIgPyB2YWx1ZSA6IHZhbHVlICogMTAwMClcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTZEODhcdTYwNkZcdTZCQjVcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTBcdTdFQUZcdTY1ODdcdTVCNTdcdTMwMDFcdTZCQjVcdTdDN0JcdTU3OEJcdTMwMDFAXHU2NzNBXHU1NjY4XHU0RUJBXHUzMDAxXHU1NkRFXHU1OTBEXHU3NkVFXHU2ODA3XHUzMDAyXG4gKiBcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHU1M0VBXHU1M0Q2XHU1M0JCXHU2Mzg5IENRIFx1NjgwN1x1OEJCMFx1NTQwRVx1NzY4NFx1N0VBRlx1NjU4N1x1NUI1N1x1RkYwOFx1NEUwRVx1NTNDMlx1ODAwM1x1OTg3OVx1NzZFRSBpbmJvdW5kLmpzIFx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHJhdyBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdTYyMTZcdTUzOUZcdTU5Q0JcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTdBN0FcdTRFMzJcdTg4NjhcdTc5M0FcdTRFMERcdTc3RTVcdTkwNTNcdUZGMENcdTZCNjRcdTY1RjZcdTRFRkJcdTRGNTUgQCBcdTkwRkRcdTYzMDlcdTMwMENAXHU2N0QwXHU0RUJBXHUzMDBEXHU4QkIwXHU1RjU1XHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTVGNTJcdTRFMDBcdTUzMTZcdTdFRDNcdTY3OUNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplTWVzc2FnZShcbiAgcmF3OiB1bmtub3duLFxuICBzZWxmVWluOiBzdHJpbmcsXG4pOiB7IHRleHQ6IHN0cmluZzsgc2Vnczogc3RyaW5nW107IGF0Qm90OiBib29sZWFuOyByZXBseVRvOiBzdHJpbmcgfCBudWxsIH0ge1xuICBjb25zdCBzZWdzOiBzdHJpbmdbXSA9IFtdXG4gIGNvbnN0IHRleHRzOiBzdHJpbmdbXSA9IFtdXG4gIGxldCBhdEJvdCA9IGZhbHNlXG4gIGxldCByZXBseVRvOiBzdHJpbmcgfCBudWxsID0gbnVsbFxuXG4gIGNvbnN0IHNlZ21lbnRzOiB1bmtub3duW10gPSBBcnJheS5pc0FycmF5KHJhdylcbiAgICA/IHJhd1xuICAgIDogdHlwZW9mIHJhdyA9PT0gJ3N0cmluZydcbiAgICAgID8gW3sgdHlwZTogJ3RleHQnLCBkYXRhOiB7IHRleHQ6IHJhdy5yZXBsYWNlKC9cXFtDUTpbXlxcXV0qXFxdL2csICcnKSB9IH1dXG4gICAgICA6IFtdXG5cbiAgZm9yIChjb25zdCBpdGVtIG9mIHNlZ21lbnRzKSB7XG4gICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgY29udGludWVcbiAgICBjb25zdCBzZWcgPSBpdGVtIGFzIHsgdHlwZT86IHVua25vd247IGRhdGE/OiB1bmtub3duIH1cbiAgICBjb25zdCB0eXBlID0gdHlwZW9mIHNlZy50eXBlID09PSAnc3RyaW5nJyA/IHNlZy50eXBlIDogJydcbiAgICBjb25zdCBkYXRhID0gKHNlZy5kYXRhICYmIHR5cGVvZiBzZWcuZGF0YSA9PT0gJ29iamVjdCcgPyBzZWcuZGF0YSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICAgIGlmICh0eXBlKSBzZWdzLnB1c2godHlwZSlcbiAgICBzd2l0Y2ggKHR5cGUpIHtcbiAgICAgIGNhc2UgJ3RleHQnOlxuICAgICAgICB0ZXh0cy5wdXNoKFN0cmluZyhkYXRhLnRleHQgPz8gJycpKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnYXQnOiB7XG4gICAgICAgIGNvbnN0IHFxID0gU3RyaW5nKGRhdGEucXEgPz8gJycpXG4gICAgICAgIGlmIChzZWxmVWluICE9PSAnJyAmJiBxcSA9PT0gc2VsZlVpbikgYXRCb3QgPSB0cnVlXG4gICAgICAgIGVsc2UgdGV4dHMucHVzaChgQCR7U3RyaW5nKGRhdGEubmFtZSA/PyBxcSl9IGApXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG4gICAgICBjYXNlICdyZXBseSc6XG4gICAgICAgIHJlcGx5VG8gPSBTdHJpbmcoZGF0YS5pZCA/PyAnJykgfHwgbnVsbFxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZmFjZSc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg4NjhcdTYwQzVdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ21mYWNlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNVx1NTMwNV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnaW1hZ2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NkZFXHU3MjQ3XScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdyZWNvcmQnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4QkVEXHU5N0YzXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICd2aWRlbyc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg5QzZcdTk4OTFdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ2ZpbGUnOlxuICAgICAgICB0ZXh0cy5wdXNoKGBbXHU2NTg3XHU0RUY2ICR7U3RyaW5nKGRhdGEubmFtZSA/PyBkYXRhLmZpbGUgPz8gJycpfV1gKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnanNvbic6XG4gICAgICBjYXNlICd4bWwnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1MzYxXHU3MjQ3XHU2RDg4XHU2MDZGXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdwb2tlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NjIzM1x1NEUwMFx1NjIzM10nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZm9yd2FyZCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU0MDhcdTVFNzZcdThGNkNcdTUzRDFdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGRlZmF1bHQ6XG4gICAgICAgIGJyZWFrXG4gICAgfVxuICB9XG5cbiAgLy8gQCBcdTZCQjVcdTgxRUFcdTVFMjZcdTVDM0VcdTk2OEZcdTdBN0FcdTY4M0NcdUZGMENcdTcyNDdcdTZCQjVcdTk5OTZcdTVDM0VcdTUzQzhcdTVFMzhcdTY3MDlcdTdBN0FcdTY4M0NcdUZGMUFcdTU0MDhcdTVFNzZcdTU0MEVcdTYyOEFcdThGREVcdTdFRURcdTdBN0FcdTY4M0NcdTY1MzZcdTYyMTBcdTRFMDBcdTRFMkFcdUZGMENcdTkwN0ZcdTUxNERcdTMwMENAXHU2NzRFXHU1NkRCICBcdTRFMDBcdThENzdcdTMwMERcbiAgY29uc3QgdGV4dCA9IHRleHRzXG4gICAgLmpvaW4oJycpXG4gICAgLnJlcGxhY2UoL1sgXFx0XXsyLH0vZywgJyAnKVxuICAgIC5yZXBsYWNlKC9cXHMrXFxuL2csICdcXG4nKVxuICAgIC50cmltKClcbiAgcmV0dXJuIHsgdGV4dCwgc2VncywgYXRCb3QsIHJlcGx5VG8gfVxufVxuXG4vKipcbiAqIFx1NjI4QSBPbmVCb3QgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXG4gKiBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdTRFMEVcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTkwRkRcdThENzBcdThGRDlcdTRFMDBcdTRFRkRcdUZGMENcdTRGRERcdThCQzFcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMDhtaWQgLyBzZXEgLyBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdUZGMDlcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdTMwMDJcbiAqIEBwYXJhbSBtc2cgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1RkYwOCdncm91cDoxMjMnIHwgJ3ByaXZhdGU6Nzg5J1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGJmIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1RkYxQlx1NUI5RVx1NjVGNlx1NkQ4OFx1NjA2Rlx1NEYyMCBudWxsXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucy5zZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMENcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDJcbiAqIEByZXR1cm5zIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0b0ZlZWRSZWNvcmQoXG4gIG1zZzogSGlzdG9yeU1zZyxcbiAgY2hhdElkOiBzdHJpbmcsXG4gIGJmOiBGZWVkUmVjb3JkWydiZiddLFxuICBvcHRpb25zOiBOb3JtYWxpemVPcHRpb25zID0ge30sXG4pOiBGZWVkUmVjb3JkIHtcbiAgY29uc3Qgc2VuZGVyID0gbXNnLnNlbmRlciA/PyB7fVxuICBjb25zdCB1aWQgPSBTdHJpbmcoc2VuZGVyLnVzZXJfaWQgPz8gbXNnLnVzZXJfaWQgPz8gJycpXG4gIGNvbnN0IG1lc3NhZ2VJZCA9IG1zZy5tZXNzYWdlX2lkID8/IG1zZy5yZWFsX2lkXG4gIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVNZXNzYWdlKG1zZy5tZXNzYWdlID8/IG1zZy5yYXdfbWVzc2FnZSwgb3B0aW9ucy5zZWxmVWluID8/ICcnKVxuXG4gIHJldHVybiB7XG4gICAgdjogMSxcbiAgICBjaGF0SWQsXG4gICAga2luZDogY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpID8gJ2dyb3VwJyA6ICdwcml2YXRlJyxcbiAgICBtaWQ6IG1lc3NhZ2VJZCA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2VJZCA9PT0gbnVsbCB8fCBtZXNzYWdlSWQgPT09ICcnID8gbnVsbCA6IFN0cmluZyhtZXNzYWdlSWQpLFxuICAgIHNlcTogbnVtYmVyT3JOdWxsKG1zZy5tZXNzYWdlX3NlcSksXG4gICAgYXQ6IHRvTWlsbGlzKG1zZy50aW1lKSxcbiAgICB1aWQsXG4gICAgbmljazogU3RyaW5nKHNlbmRlci5jYXJkIHx8IHNlbmRlci5uaWNrbmFtZSB8fCB1aWQpLFxuICAgIHJvbGU6IFN0cmluZyhzZW5kZXIucm9sZSA/PyAnJyksXG4gICAgdGV4dDogbm9ybWFsaXplZC50ZXh0LFxuICAgIHNlZ3M6IG5vcm1hbGl6ZWQuc2VncyxcbiAgICBhdEJvdDogbm9ybWFsaXplZC5hdEJvdCxcbiAgICByZXBseVRvOiBub3JtYWxpemVkLnJlcGx5VG8sXG4gICAgcmVjYWxsZWQ6IGZhbHNlLFxuICAgIHNyYzogYmYgPT09IG51bGwgPyAnbGl2ZScgOiAnYmFja2ZpbGwnLFxuICAgIGJmLFxuICB9XG59XG5cbi8qKlxuICogXHU0RUNFXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU1M0Q2XHU1MUZBXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU1MTdDXHU1QkI5IGRhdGEubWVzc2FnZXMgXHU0RTBFXHU5ODc2XHU1QzQyIG1lc3NhZ2VzIFx1NEUyNFx1NzlDRFx1NTMwNVx1NkNENVx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXG4gKiBAcmV0dXJucyBcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTk3NUVcdTVCRjlcdThDNjFcdTY3NjFcdTc2RUVcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbWVzc2FnZXNPZihqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IEhpc3RvcnlNc2dbXSB7XG4gIGNvbnN0IGRhdGEgPSBqc29uLmRhdGEgJiYgdHlwZW9mIGpzb24uZGF0YSA9PT0gJ29iamVjdCcgPyAoanNvbi5kYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XG4gIGNvbnN0IGxpc3QgPSBkYXRhLm1lc3NhZ2VzID8/IGpzb24ubWVzc2FnZXNcbiAgcmV0dXJuIEFycmF5LmlzQXJyYXkobGlzdCkgPyBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgSGlzdG9yeU1zZyA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JykgOiBbXVxufVxuXG4vKipcbiAqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1NTE3MVx1NzUyOFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdTMwMDJcbiAqIEBwYXJhbSBpZEZpZWxkIFx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTVCNTdcdTZCQjVcdTU0MERcdUZGMDhncm91cF9pZCAvIHVzZXJfaWRcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBpZCBcdTRGMUFcdThCRERcdTUzRjdcdTMwMDJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjFCXHU1OTMxXHU4RDI1XHU2MjlCXHU5NTE5XHVGRjA4XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHU1NDJCXHU1MzlGXHU1NkUwXHVGRjA5XHVGRjBDXHU0RTBEXHU5MUNEXHU4QkQ1XHUzMDAyXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIGZldGNoSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICBhY3Rpb246IHN0cmluZyxcbiAgaWRGaWVsZDogJ2dyb3VwX2lkJyB8ICd1c2VyX2lkJyxcbiAgaWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMsXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHRocm93IG5ldyBFcnJvcignXHU2Q0ExXHU2NzA5IE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1OEJGN1x1NTE0OFx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnKVxuICBjb25zdCBudW1lcmljID0gTnVtYmVyKFN0cmluZyhpZCB8fCAnJykudHJpbSgpKVxuICBpZiAoIU51bWJlci5pc0ludGVnZXIobnVtZXJpYykgfHwgbnVtZXJpYyA8PSAwKSB0aHJvdyBuZXcgRXJyb3IoYCR7aWRGaWVsZH0gXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtpZH1gKVxuXG4gIGNvbnN0IHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0geyBbaWRGaWVsZF06IG51bWVyaWMsIGNvdW50OiBvcHRzLmNvdW50ID8/IDUwIH1cbiAgaWYgKG9wdHMuc2VxICE9PSB1bmRlZmluZWQpIHBheWxvYWQubWVzc2FnZV9zZXEgPSBvcHRzLnNlcVxuXG4gIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB0cnkge1xuICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKGVuZHBvaW50LCBhY3Rpb24sIHBheWxvYWQsIG9wdHMudGltZW91dE1zID8/IDgwMDApXG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvckRldGFpbChlcnJvcil9YClcbiAgfVxuICBpZiAoIShqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKSB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWApXG4gIHJldHVybiBtZXNzYWdlc09mKGpzb24pXG59XG5cbi8qKlxuICogXHU2MkM5XHU3RkE0XHU4MDRBXHU1Mzg2XHU1M0YyXHUzMDAyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXG4gKiBAcGFyYW0gZ3JvdXBJZCBcdTdGQTRcdTUzRjdcdTMwMDJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0XHU5ODdBXHU1RThGXHVGRjBDXHU5MDFBXHU1RTM4XHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmZXRjaEdyb3VwSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICBncm91cElkOiBzdHJpbmcsXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zID0ge30sXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2dyb3VwX21zZ19oaXN0b3J5JywgJ2dyb3VwX2lkJywgZ3JvdXBJZCwgb3B0cylcbn1cblxuLyoqXG4gKiBcdTYyQzlcdTc5QzFcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEBwYXJhbSB1c2VySWQgXHU1QkY5XHU2NUI5IFFRIFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoRnJpZW5kSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICB1c2VySWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZnJpZW5kX21zZ19oaXN0b3J5JywgJ3VzZXJfaWQnLCB1c2VySWQsIG9wdHMpXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU0RjFBXHU4QkREXHU4QkZCXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RThDXHVGRjFBXHU2QkNGXHU0RTJBXHU0RjFBXHU4QkREXHU0RTI0XHU0RTJBXHU3MkVDXHU3QUNCXHU1RjAwXHU1MTczXHVGRjBDXHJcbi8vICAgXHU4QkZCXHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA4XHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU3QjJDXHU0RTAwXHU5MDUzXHU5NUY4XHVGRjBDXHU3QkExXHU1MjMwXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjFCXHJcbi8vICAgXHU1MTk5XHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHVGRjA4XHU2Mjk1XHU5MDEyXHU1QzQyXHU1NTJGXHU0RTAwXHU1MUZBXHU1M0UzXHU2OEMwXHU2N0U1XHVGRjA5XHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwOVx1Njc2MVx1Nzg2Q1x1ODlDNFx1NTIxOVx1RkYxQVxyXG4vLyAgIDEuIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQVx1OEJGQiArIFx1NTE5OVx1RkYwQ1x1NzUzMVx1NEVFM1x1NzgwMVx1NzdFRFx1OERFRlx1NEZERFx1OEJDMVx1RkYwQ1x1NEUwRFx1NTE5OVx1OEZEQiBhY2Nlc3MuanNvblx1RkYwOFx1OTY5MFx1NzlDMVx1OTc2Mlx1NjcwMFx1NUMwRlx1RkYwOVx1RkYxQlxyXG4vLyAgIDIuIFx1Njc0M1x1OTY1MFx1NEUwMFx1NUY4Qlx1NjdFNVx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYwQ1x1NkJDRlx1NkIyMVx1NzNCMFx1NjdFNVx1NUY1M1x1NEUwQlx1NTAzQ1x1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1NTIyNFx1NUI5QVx1N0VEM1x1Njc5Q1x1RkYwOFx1NjRBNFx1OTUwMFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1RkYxQlxyXG4vLyAgIDMuIFx1NTNFQVx1NjcwOSBmYWxzZSBcdTIxOTIgdHJ1ZSAvIHRydWUgXHUyMTkyIGZhbHNlIFx1NjI0RFx1N0I5N1x1NTNEOFx1NjZGNFx1RkYwQ1x1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUwRFx1OTFDRFx1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuLi9zdG9yZS5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhhY2Nlc3MuanNvbiBcdTc2ODRcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBDaGF0UGVybXMge1xyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICByZWFkOiBib29sZWFuXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1MzAwMiAqL1xyXG4gIHdyaXRlOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU3Njg0XHU4RDc3XHU3MEI5XHU1MjI0XHU1QjlBXHU3NTI4XHVGRjFCXHU0RUNFXHU2NzJBXHU2Mzg4XHU0RTg4XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICByZWFkR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgd3JpdGVHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTg5RTNcdTkxQ0FcdTMwMENcdThGRDlcdTZCQjVcdTY1RjZcdTk1RjRcdTRFM0FcdTRFQzBcdTRFNDhcdTZDQTFcdTY3MDlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMERcdTMwMDIgKi9cclxuICByZXZva2VkUmVhZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlZFdyaXRlQXQ6IG51bWJlciB8IG51bGxcclxufVxyXG5cclxuLyoqIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUwRVx1NjI5NVx1OTAxMlx1NUM0Mlx1NTNFQVx1NzUyOFx1OEZEOVx1NTFFMFx1NEUyQVx1NjVCOVx1NkNENVx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI1OFx1NTBBOFx1N0VDNlx1ODI4Mlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc1N0b3JlIHtcclxuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4QkZCXHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cclxuICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUJcdThGRDRcdTU2REVcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTUzRDFcdTc1MUZcdTRFODYgZmFsc2UgXHUyMTkyIHRydWVcdUZGMDhcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTk3NjBcdTVCODNcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDIgKi9cclxuICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMDhcdTVERjJcdTVCNThcdTY1NzBcdTYzNkVcdTRGRERcdTc1NTlcdUZGMENcdTUzRUFcdTY2MkZcdTUwNUNcdTZCNjJcdTYzQTVcdTY1MzZcdTRFMEVcdTZEODhcdThEMzlcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2Mzg4XHU0RTg4XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NjI5NVx1OTAxMlx1NUM0Mlx1NEUwQlx1NkIyMVx1NjhDMFx1NjdFNVx1NUMzMVx1NjJEMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU1MjE3XHU1MUZBXHU2MjQwXHU2NzA5XHU4NDNEXHU4RkM3XHU3NkQ4XHU3Njg0XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwXHVGRjA4XHU0RTBEXHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5XHVGRjBDXHU2MzA5IGNoYXRJZCBcdTYzOTJcdTVFOEZcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz5cclxuICAvKiogXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMDlcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICBvd25lckNoYXRJZCgpOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1NjI0MFx1OTcwMFx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc09wdGlvbnMge1xyXG4gIC8qKiBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTUyMTlcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI/OiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1Njc2NVx1ODFFQVx1OTE0RFx1N0Y2RVx1RkYwOVx1RkYxQlx1NEUzQVx1N0E3QVx1NjVGNlx1NEUwRFx1NTA1QVx1MzAwQ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwRFx1NzdFRFx1OERFRlx1MzAwMlxyXG4gICAqICBcdTRGMjBcdTUxRkRcdTY1NzBcdTY1RjZcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFCYWNjZXNzLmpzb24gXHU1NzRGXHU2Mzg5XHU2NUY2XHU1NzI4XHU4RkQ5XHU5MUNDXHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBXHU2NzQzXHU5NjUwXHU4NDNEXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0IGFjY2Vzcy5qc29uXHUzMDAyICovXHJcbmNvbnN0IEFDQ0VTU19GSUxFID0gJ2FjY2Vzcy5qc29uJ1xyXG5cclxuLyoqIFx1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1NUY2Mlx1NzJCNlx1RkYxQVx1NTNFQVx1NjcwOSBjaGF0cyBcdTRFMDBcdTVDNDJcdUZGMENpZCBcdTVGNjJcdTU5ODIgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknXHUzMDAyICovXHJcbmludGVyZmFjZSBBY2Nlc3NGaWxlIHtcclxuICBjaGF0czogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTAyMFx1NEUwMFx1NEVGRFx1N0E3QVx1Njc0M1x1OTY1MFx1RkYxQVx1OEJGQlx1NTE5OVx1OTBGRFx1NTE3M1x1MzAwMVx1NTZEQlx1NEUyQVx1NjVGNlx1NTIzQlx1OTBGRFx1N0E3QVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTkwRkRcdTY2MkZcdTY1QjBcdTVCOUVcdTRGOEJcdUZGMENcdTkwN0ZcdTUxNERcdTUxNzFcdTRFQUJcdTVGMTVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGVtcHR5UGVybXMoKTogQ2hhdFBlcm1zIHtcclxuICByZXR1cm4ge1xyXG4gICAgcmVhZDogZmFsc2UsXHJcbiAgICB3cml0ZTogZmFsc2UsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXHJcbiAgICByZXZva2VkUmVhZEF0OiBudWxsLFxyXG4gICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU1M0VBXHU4QkE0XHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU1MTc2XHU0RjU5XHU1RjUzIG51bGxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjU4N1x1NEVGNlx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTc2ODRcdTY1RjZcdTk1RjRcdTYyMzNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNUaW1lKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2ODNDXHU2NTM2XHU3QTg0XHU2MjEwIENoYXRQZXJtc1x1RkYwQ1x1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NEUwMFx1NUY4Qlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IGFjY2Vzcy5qc29uIFx1OTFDQ1x1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTY3NDNcdTk2NTBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZVBlcm1zKHJhdzogdW5rbm93bik6IENoYXRQZXJtcyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICByZWFkOiBzcmMucmVhZCA9PT0gdHJ1ZSxcclxuICAgIHdyaXRlOiBzcmMud3JpdGUgPT09IHRydWUsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBhc1RpbWUoc3JjLnJlYWRHcmFudGVkQXQpLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IGFzVGltZShzcmMud3JpdGVHcmFudGVkQXQpLFxyXG4gICAgcmV2b2tlZFJlYWRBdDogYXNUaW1lKHNyYy5yZXZva2VkUmVhZEF0KSxcclxuICAgIHJldm9rZWRXcml0ZUF0OiBhc1RpbWUoc3JjLnJldm9rZWRXcml0ZUF0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgYWNjZXNzLmpzb24gXHU1RUZBXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU1MjM3XHU3MEVEXHU4ODY4ICsgXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBY2Nlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUFjY2Vzc1N0b3JlKG9wdGlvbnM6IEFjY2Vzc09wdGlvbnMpOiBBY2Nlc3NTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKCksIEFDQ0VTU19GSUxFKVxyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3M0IwXHU1M0Q2XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU5MTREXHU3RjZFXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjdXJyZW50T3duZXJJZCgpOiBzdHJpbmcge1xyXG4gICAgY29uc3QgdWluID0gdHlwZW9mIG9wdGlvbnMub3duZXJVaW4gPT09ICdmdW5jdGlvbicgPyBvcHRpb25zLm93bmVyVWluKCkgOiBvcHRpb25zLm93bmVyVWluXHJcbiAgICByZXR1cm4gdWluID8gYHByaXZhdGU6JHt1aW59YCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU2QkNGXHU2NzYxXHU2RDg4XHU2MDZGXHU5MEZEXHU4OTgxXHU2N0U1XHVGRjBDXHU2MjQwXHU0RUU1XHU1M0VBXHU2N0U1XHU4RkQ5XHU5MUNDXHUzMDAxXHU0RTBEXHU2N0U1XHU3OEMxXHU3NkQ4XHUzMDAyICovXHJcbiAgY29uc3QgdGFibGUgPSBuZXcgTWFwPHN0cmluZywgQ2hhdFBlcm1zPigpXHJcblxyXG4gIC8qKiByZWFkSnNvbiBcdTc2ODQgZmFsbGJhY2sgXHU3NTI4XHU0RTAwXHU0RTJBXHU1NkZBXHU1QjlBXHU1QkY5XHU4QzYxXHVGRjBDXHU5NzYwXHU1RjE1XHU3NTI4XHU3NkY4XHU3QjQ5XHU1MjI0XHU2NUFEXHUzMDBDXHU2NTg3XHU0RUY2XHU1NzI4XHU0RjQ2XHU4QkZCXHU0RTBEXHU1MUZBXHU2NzY1XHUzMDBEXHUzMDAyICovXHJcbiAgY29uc3QgZmFsbGJhY2s6IEFjY2Vzc0ZpbGUgPSB7IGNoYXRzOiB7fSB9XHJcbiAgY29uc3QgcmF3ID0gcmVhZEpzb248QWNjZXNzRmlsZT4oZmlsZSwgZmFsbGJhY2spXHJcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xyXG4gICAgbG9nPy53YXJuKGBhY2Nlc3MuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTMwMENcdTUxNjhcdTkwRThcdTY3MkFcdTYzODhcdTY3NDNcdTMwMERcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcclxuICB9XHJcbiAgY29uc3QgY2hhdHMgPSByYXcgJiYgdHlwZW9mIHJhdy5jaGF0cyA9PT0gJ29iamVjdCcgJiYgcmF3LmNoYXRzICE9PSBudWxsID8gcmF3LmNoYXRzIDoge31cclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhjaGF0cykpIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZVBlcm1zKHZhbHVlKSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU1M0VGXHU1MTczXHU3Njg0XHU5MEEzXHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGlzT3duZXIoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXHJcbiAgICByZXR1cm4gb3duZXJJZCAhPT0gJycgJiYgY2hhdElkID09PSBvd25lcklkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTRFMDBcdTY4M0NcdTY3NDNcdTk2NTBcdUZGMENcdTZDQTFcdTY3MDlcdTVDMzFcdTYzMDlcdTdBN0FcdTY3NDNcdTk2NTBcdTVFRkFcdTRFMDBcdTY4M0NcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTk2OEZcdTU0MEVcdTY1MzlcdTVCNTdcdTZCQjVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzBFRFx1ODg2OFx1OTFDQ1x1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NTNFRlx1NzZGNFx1NjNBNVx1NjUzOVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVuc3VyZShjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XHJcbiAgICBjb25zdCBleGlzdGluZyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICBpZiAoZXhpc3RpbmcgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGV4aXN0aW5nXHJcbiAgICBjb25zdCBmcmVzaCA9IGVtcHR5UGVybXMoKVxyXG4gICAgdGFibGUuc2V0KGNoYXRJZCwgZnJlc2gpXHJcbiAgICByZXR1cm4gZnJlc2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NzBFRFx1ODg2OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBhY2Nlc3MuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYxQVx1NTE0OFx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XHJcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIENoYXRQZXJtcz4gPSB7fVxyXG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBwZXJtc10gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gcGVybXNcclxuICAgIHdyaXRlSnNvbihmaWxlLCB7IGNoYXRzOiBvdXQgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZVxyXG4gICAgfSxcclxuXHJcbiAgICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXHJcbiAgICAgIHBlcm1zLnJlYWQgPSB0cnVlXHJcbiAgICAgIHBlcm1zLnJlYWRHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbnVsbFxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ucmVhZCAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy5yZWFkID0gZmFsc2VcclxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxyXG4gICAgICBwZXJtcy53cml0ZSA9IHRydWVcclxuICAgICAgcGVybXMud3JpdGVHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG51bGxcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy53cml0ZSAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy53cml0ZSA9IGZhbHNlXHJcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbm93KClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz4ge1xyXG4gICAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxyXG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV1cclxuICAgICAgICAuZmlsdGVyKChbY2hhdElkXSkgPT4gY2hhdElkICE9PSBvd25lcklkKVxyXG4gICAgICAgIC5tYXAoKFtjaGF0SWQsIHBlcm1zXSkgPT4gKHsgY2hhdElkLCAuLi5wZXJtcyB9KSlcclxuICAgICAgICAuc29ydCgoYSwgYikgPT4gKGEuY2hhdElkIDwgYi5jaGF0SWQgPyAtMSA6IGEuY2hhdElkID4gYi5jaGF0SWQgPyAxIDogMCkpXHJcbiAgICB9LFxyXG5cclxuICAgIG93bmVyQ2hhdElkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBjdXJyZW50T3duZXJJZCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxuLy9cbi8vIFx1NTNFQVx1OEJCMFx1MzAwQ1x1NTIyMFx1NEU4Nlx1NEVDMFx1NEU0OFx1NEUxQ1x1ODk3Rlx1MzAwRFx1OEZEOVx1N0M3Qlx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdUZGMUFcbi8vICAgLSBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTRFMDBcdTg4NEMgSlNPTlx1RkYwQ2FwcGVuZC1vbmx5XHVGRjBDXHU0RTBEXHU1MDVBXHU4RjZFXHU4RjZDXHVGRjFCXG4vLyAgIC0gXHU1MTk5XHU1MTY1XHU1MjREXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTJBOFx1NEY1Q1x1NjNDRlx1OEZGMFx1OTFDQ1x1NkRGN1x1OEZEQiB0b2tlbiAvIFx1NUJDNlx1NzgwMVx1RkYxQlxuLy8gICAtIFx1NTI0RFx1N0FFRlx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1NTNFQVx1NjYyRlx1NEY1M1x1OUE4Q1x1RkYwQ1x1NTQwRVx1N0FFRlx1NzU1OVx1NzVENVx1NjYyRlx1NUU5NVx1N0VCRlx1RkYxQVx1NzZGNFx1NjNBNVx1OEMwMyBBUEkgXHU0RTVGXHU0RjFBXHU3NTU5XHU0RTAwXHU2NzYxXHUzMDAyXG5cbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuXG4vKiogXHU3NTU5XHU3NUQ1XHU3Njg0XHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHVGRjA4XHU1QzA2XHU2NzY1XHU2NzA5XHU2NUIwXHU3Njg0XHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU1MkE4XHU0RjVDXHU1QzMxXHU1RjgwXHU4RkQ5XHU5MUNDXHU1MkEwXHVGRjA5XHUzMDAyICovXG5leHBvcnQgdHlwZSBBdWRpdEFjdGlvbiA9ICdmZWVkLnJlbW92ZSdcblxuLyoqIFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1OEJCMFx1NUY1NVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdEVudHJ5IHtcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NTNEMVx1NzUxRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIGF0OiBudW1iZXJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1MzAwMiAqL1xuICBhY3Rpb246IEF1ZGl0QWN0aW9uXG4gIC8qKiBcdTZEODlcdTUzQ0FcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVkOiBudW1iZXJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xuICBjdXJzb3JzPzogYm9vbGVhblxuICAvKiogXHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGdhcHM/OiBudW1iZXJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYxQWFwaSA9IFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NzZGNFx1NjNBNVx1OEMwM1x1NzUyOFx1MzAwMiAqL1xuICB2aWE/OiBzdHJpbmdcbn1cblxuLyoqIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdFN0b3JlIHtcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwOFx1NTkzMVx1OEQyNVx1NTNFQVx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYwOVx1MzAwMiAqL1xuICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkXG4gIC8qKiBcdThCRkJcdTY3MDBcdThGRDEgbGltaXQgXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHVGRjBDXHU0RjlCXHU2RDRCXHU4QkQ1XHU0RTBFXHU2MzkyXHU5NjlDXHUzMDAyICovXG4gIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdE9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NTg3XHU0RUY2XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQXVkaXRPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGl0KG9wdGlvbnM6IEF1ZGl0T3B0aW9ucyk6IEF1ZGl0U3RvcmUge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdhdWRpdC5qc29ubCcpXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NTE0OFx1ODEzMVx1NjU0Rlx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gZW50cnkgXHU1QjhDXHU2NTc0XHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NEUwMFx1ODg0QyBKU09OXHVGRjA4XHU0RTBEXHU1NDJCXHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB0b0xpbmUoZW50cnk6IEF1ZGl0RW50cnkpOiBzdHJpbmcge1xuICAgIHJldHVybiByZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIG1rZGlyU3luYyhvcHRpb25zLmRhdGFEaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXG4gICAgICAgIGFwcGVuZEZpbGVTeW5jKGZpbGUsIGAke3RvTGluZSh7IC4uLmVudHJ5LCBhdDogbm93KCkgfSl9XFxuYCwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbG9nPy53YXJuKGBcdTc1NTlcdTc1RDVcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgICAgfVxuICAgIH0sXG5cbiAgICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdIHtcbiAgICAgIGxldCB0ZXh0ID0gJydcbiAgICAgIHRyeSB7XG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybiBbXVxuICAgICAgfVxuICAgICAgY29uc3Qgb3V0OiBBdWRpdEVudHJ5W10gPSBbXVxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQuc3BsaXQoJ1xcbicpKSB7XG4gICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgb3V0LnB1c2goSlNPTi5wYXJzZShsaW5lKSBhcyBBdWRpdEVudHJ5KVxuICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTRFMERcdTk2M0JcdTU4NUVcdThCRkJcdTUzRDZcdUZGMENcdThERjNcdThGQzdcdTUzNzNcdTUzRUZcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIGxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IGxpbWl0ID8gb3V0LnNsaWNlKC1saW1pdCkgOiBvdXRcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NjI4QVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1ODg2NVx1OEZEQiBmZWVkXHVGRjBDXHU1RTc2XHU2MjhBXHUzMDBDXHU4ODY1XHU1MjMwXHU1NEVBXHUzMDBEXHUzMDBDXHU4ODY1XHU0RTBEXHU1MjMwXHU1NEVBXHUzMDBEXHU4QkIwXHU0RTBCXHU2NzY1XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU1NkRCIC8gXHUwMEE3XHU0RTk0XHVGRjFBXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1MzU1IHdvcmtlclx1RkYwQ0ZJRk8gXHU0RTMyXHU4ODRDXHVGRjBDXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU2MkM5XHU1QjhDXHU1MThEXHU0RTBCXHU0RTAwXHU0RTJBXHVGRjA4XHU5NjUwXHU5MDFGXHU5NzYwXHU2Q0U4XHU1MTY1XHU3Njg0IHNsZWVwXHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBEXHU3NzFGXHU3QjQ5XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU0RUNFXHU2NzAwXHU2NUIwXHU1RjgwXHU1NkRFXHU3RkZCXHU5ODc1XHVGRjBDXHU3NkY0XHU1MjMwXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IGxhc3RNaWQgLyBcdTdGRkJcdTUyMzBcdTU5MzQgLyBcdThGQkVcdTRFMEFcdTk2NTBcdUZGMUJcbi8vICAgLSBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgXHUyMTkyIFx1NTA1Q1x1NkI2Mlx1N0ZGQlx1OTg3NVx1RkYxQlx1N0ZGQlx1NTIzMFx1NTkzNFx1NjcyQVx1NTQ3RFx1NEUyRCAvIFx1OEQ4NVx1NEUwQVx1OTY1MCBcdTIxOTIgXHU4QkIwIGdhcHMuanNvblx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYxQlxuLy8gICAtIFx1NjJDOVx1NTIzMFx1NzY4NFx1NkQ4OFx1NjA2Rlx1N0VERlx1NEUwMFx1OEQ3MCB0b0ZlZWRSZWNvcmQgKyBmZWVkLmFwcGVuZElmQWJzZW50XHVGRjBDXHU0RTBFIGxpdmUgXHU2RDQxXHU5NzYwXHU1RTQyXHU3QjQ5XHU5NTJFXHU4MUVBXHU3MTM2XHU5MUNEXHU1M0UwXHU1M0JCXHU5MUNEXHVGRjFCXG4vLyAgIC0gXHU2N0QwXHU5ODc1XHU1OTMxXHU4RDI1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAxXHU0RTBEXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjBDXHU3RUU3XHU3RUVEXHU0RTBCXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU5NTE5XHU4QkVGXHU4QkExXHU2NTcwXHU0RTBFXHU5MUNEXHU4QkQ1XHU3NTU5XHU3RUQ5XHU3QjU2XHU3NTY1XHU1QzQyXHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgdG9GZWVkUmVjb3JkLCB0eXBlIEhpc3RvcnlNc2cgfSBmcm9tICcuLi9vbmVib3QvaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXG5leHBvcnQgdHlwZSBCYWNrZmlsbFJlYXNvbiA9ICdncmFudCcgfCAncmVzdGFydCcgfCAncmVjb25uZWN0J1xuXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFByb2dyZXNzIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1REYyXHU1MTY1XHU1RTkzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGRvbmU6IG51bWJlclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXG4gIHRvdGFsOiBudW1iZXJcbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NzY4NFx1OTAxQVx1NzdFNVx1RkYxQVx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1OTBGRFx1NTNEMVx1NEUwMFx1NkIyMVx1RkYwQ1x1ODhDNVx1OTE0RFx1NUM0Mlx1NzUyOFx1NUI4M1x1NkUwNVx1OEZEQlx1NUVBNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxuICAvKiogXHU2NzJDXHU2QjIxXHU0RjVDXHU0RTFBXHU2NjJGXHU1NDI2XHU1NkUwXHU1RjAyXHU1RTM4XHU2M0QwXHU1MjREXHU3RUQzXHU2NzVGXHVGRjA4XHU3RkZCXHU5ODc1XHU1OTMxXHU4RDI1XHU0RTBEXHU3Qjk3XHU1RjAyXHU1RTM4XHVGRjBDXHU1M0VBXHU2NzA5XHU2MTBGXHU1OTE2XHU2MjREXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgZXJyb3I6IGJvb2xlYW5cbn1cblxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcbiAgLyoqIFx1NTE2NVx1OTYxRlx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1RkYxQlx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1OEMwM1x1NzUyOFx1NTM3M1x1OEZENFx1NTZERVx1MzAwMiAqL1xuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXG4gIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWRcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTk2MUZcdTUyMTdcdTkxQ0NcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xuICAvKiogZmVlZFx1RkYxQVx1NTZERVx1ODg2NVx1N0VEM1x1Njc5Q1x1ODQzRFx1NTIzMFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCc2VxIFx1NEUzQSB1bmRlZmluZWQgXHU4ODY4XHU3OTNBXHUzMDBDXHU2NzAwXHU2NUIwXHU0RTAwXHU5ODc1XHUzMDBEXHUzMDAyICovXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0czogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgcGFnZVNpemU/OiBudW1iZXJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTVGNTJcdTRFMDBcdTUzMTZcdTY1RjZcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbj86IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU5ODc1XHU1OTMxXHU4RDI1XHUzMDAxXHU0RjVDXHU0RTFBXHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTM5Rlx1NTZFMFx1NjU4N1x1Njg0OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwRVx1NkQ0Qlx1OEJENVx1OTBGRFx1NjMwOVx1OEZEOVx1NEUwOVx1NEUyQVx1NUI1N1x1N0IyNlx1NEUzMlx1NjVBRFx1OEEwMFx1RkYwOVx1MzAwMiAqL1xuY29uc3QgR0FQX1JFQVNPTiA9IHtcbiAgLyoqIFx1OEZCRVx1NTIzMFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjJDOVx1MzAwMiAqL1xuICBsaW1pdDogJ1x1OEQ4NVx1NEUwQVx1OTY1MCcsXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cbiAgY3Vyc29yTWlzczogJ1x1NTZERVx1NkVBRlx1NEUwRFx1NTIzMFx1NkUzOFx1NjgwNycsXG4gIC8qKiBcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXG4gIC8qKiBcdTVGMDBcdTY3M0EgLyBcdTkxQ0RcdThGREVcdTY1RjZcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgc3RhcnRFbmQ6ICdcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxufVxuXG4vKipcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcmVhbFNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKSlcbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBwYWdlIFx1NjcyQ1x1OTg3NVx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0Y1MVx1NTE3M1x1NEUwMFx1ODIyQ1x1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU5NTFBXHU3MEI5IHNlcVx1RkYxQlx1NjJGRlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9sZGVzdFNlcShwYWdlOiBIaXN0b3J5TXNnW10pOiBudW1iZXIgfCBudWxsIHtcbiAgY29uc3QgZmlyc3QgPSBwYWdlWzBdXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NTNFQVx1NjcwOVx1NEUwMFx1Njc2MVx1NjI2N1x1ODg0Q1x1OTRGRVx1RkYwQ1x1NTE2NVx1OTYxRlx1NTM3M1x1NjM5Mlx1OTYxRlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEJhY2tmaWxsT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQmFja2ZpbGxXb3JrZXIob3B0aW9uczogQmFja2ZpbGxPcHRpb25zKTogQmFja2ZpbGxXb3JrZXIge1xuICBjb25zdCB7XG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgZmV0Y2g6IGZldGNoUGFnZSxcbiAgICBsaW1pdHMsXG4gICAgcGFnZVNpemUgPSA1MCxcbiAgICByZXF1ZXN0SW50ZXJ2YWxNcyA9IDUwMCxcbiAgICBzbGVlcCA9IHJlYWxTbGVlcCxcbiAgICBub3cgPSBEYXRlLm5vdyxcbiAgICBzZWxmVWluID0gJycsXG4gICAgbG9nLFxuICB9ID0gb3B0aW9uc1xuXG4gIC8qKiBcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdTk0RkVcdUZGMUFcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdTYzOTJcdTU3MjhcdThGRDlcdTRFMDBcdTY3NjFcdTk0RkVcdTRFMEFcdTMwMDIgKi9cbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1MTY4XHU1QzQwXHU1REYyXHU1M0QxXHU1MUZBXHU3Njg0XHU4QkY3XHU2QzQyXHU2NTcwXHVGRjFBXHU1M0VBXHU2NzA5XHU1QjgzXHU0RTNBIDAgXHU2NUY2XHU3QjJDXHU0RTAwXHU5ODc1XHU3QUNCXHU1MjNCXHU1M0QxXHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU5ODc1XHU1MTQ4XHU3QjQ5XHU0RTAwXHU2QjIxXHUzMDAyICovXG4gIGxldCByZXF1ZXN0cyA9IDBcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xuICBjb25zdCBwcm9ncmVzc0NiczogQXJyYXk8KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkPiA9IFtdXG4gIC8qKiBcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxuXG4gIC8qKlxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXG4gICAqIEBwYXJhbSBwcm9ncmVzcyBcdThGREJcdTVFQTZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCB7XG4gICAgZm9yIChjb25zdCBjYiBvZiBwcm9ncmVzc0Nicykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2IocHJvZ3Jlc3MpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBAcGFyYW0gZG9uZSBcdTdFRDNcdTY3NUZcdTRGRTFcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0RG9uZShkb25lOiBCYWNrZmlsbERvbmUpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IGNiIG9mIGRvbmVDYnMpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNiKGRvbmUpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjFBXHU4QkREXHU0RTBFXHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYmFja2ZpbGxDaGF0KGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgY2FwID0gTWF0aC5tYXgoMCwgbGltaXRzW2pvYi5yZWFzb25dKVxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXG4gICAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NjI0RFx1OEMwOFx1NUY5N1x1NEUwQVx1MzAwQ1x1NTQ3RFx1NEUyRFx1MzAwRFx1RkYxQlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1NUMzMVx1NjYyRlx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1MzAwMiAqL1xuICAgIGNvbnN0IGhpdE1pZCA9IGN1cnNvcj8ubGFzdE1pZCA/PyBudWxsXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxuICAgIGxldCBzZXE6IG51bWJlciB8IHVuZGVmaW5lZFxuICAgIGxldCBmZXRjaGVkID0gMFxuICAgIGxldCBoaXQgPSBmYWxzZVxuICAgIGxldCByZWFjaGVkRW5kID0gZmFsc2VcblxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XG4gICAgICBpZiAocmVxdWVzdHMgPiAwKSBhd2FpdCBzbGVlcChyZXF1ZXN0SW50ZXJ2YWxNcylcbiAgICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4ocGFnZVNpemUsIGNhcCAtIGZldGNoZWQpXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXG4gICAgICB0cnkge1xuICAgICAgICBwYWdlID0gYXdhaXQgZmV0Y2hQYWdlKGpvYi5jaGF0SWQsIHsgc2VxLCBjb3VudCB9KVxuICAgICAgICByZXF1ZXN0cyArPSAxXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgaWYgKHBhZ2UubGVuZ3RoID09PSAwKSB7XG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW4gfSkpXG4gICAgICBmZWVkLmFwcGVuZElmQWJzZW50KHJlY29yZHMpXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxuICAgICAgZmV0Y2hlZCArPSBwYWdlLmxlbmd0aFxuICAgICAgZW1pdCh7IGNoYXRJZDogam9iLmNoYXRJZCwgZG9uZTogZmV0Y2hlZCwgdG90YWw6IGNhcCB9KVxuXG4gICAgICBpZiAoaGl0TWlkICE9PSBudWxsICYmIHBhZ2Uuc29tZSgobXNnKSA9PiBTdHJpbmcobXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWQgPz8gJycpID09PSBoaXRNaWQpKSB7XG4gICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxuICAgICAgaWYgKHBhZ2UubGVuZ3RoIDwgY291bnQgfHwgbmV4dFNlcSA9PT0gbnVsbCB8fCBuZXh0U2VxID09PSBzZXEpIHtcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIHNlcSA9IG5leHRTZXFcbiAgICB9XG5cbiAgICAvLyBcdTZDQTFcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDdcdUZGMUFcdTg5ODFcdTRFNDhcdThEODVcdTRFODZcdTRFMEFcdTk2NTBcdUZGMENcdTg5ODFcdTRFNDhcdTdGNTFcdTUxNzNcdTVDMzFcdThGRDlcdTRFNDhcdTU5MUFcdUZGMENcdTRFMjRcdTc5Q0RcdTkwRkRcdTg5ODFcdTc1NTlcdTc1RDVcbiAgICBpZiAoIWhpdCkge1xuICAgICAgaWYgKGZldGNoZWQgPj0gY2FwKSB7XG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkOiBqb2IuY2hhdElkLCBhdDogbm93KCksIHJlYXNvbjogR0FQX1JFQVNPTi5saW1pdCwgYmY6IGpvYi5yZWFzb24gfSlcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xuICAgICAgICBnYXBzLnJlY29yZCh7XG4gICAgICAgICAgY2hhdElkOiBqb2IuY2hhdElkLFxuICAgICAgICAgIGF0OiBub3coKSxcbiAgICAgICAgICByZWFzb246XG4gICAgICAgICAgICBoaXRNaWQgPT09IG51bGxcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXG4gICAgICAgICAgICAgICAgPyBHQVBfUkVBU09OLmdyYW50RW5kXG4gICAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLnN0YXJ0RW5kXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxuICAgICAgICAgIGZyb21NaWQ6IGhpdE1pZCxcbiAgICAgICAgICBiZjogam9iLnJlYXNvbixcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBcdTZFMzhcdTY4MDdcdTUzRDZcdTMwMENcdTY3MkNcdTZCMjFcdTYyQzlcdTUyMzBcdTc2ODRcdTY3MDBcdTY1QjBcdTRFMDBcdTY3NjFcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTVGMDBcdTY3M0EvXHU5MUNEXHU4RkRFXHU0RUNFXHU4RkQ5XHU5MUNDXHU1RjgwXHU0RTBBXHU2M0E1XG4gICAgaWYgKGNvbGxlY3RlZC5sZW5ndGggPiAwKSB7XG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNvbGxlY3RlZCkgaWYgKHJlYy5hdCA+PSBuZXdlc3QuYXQpIG5ld2VzdCA9IHJlY1xuICAgICAgY3Vyc29ycy5zZXQoam9iLmNoYXRJZCwgeyBsYXN0TWlkOiBuZXdlc3QubWlkLCBsYXN0U2VxOiBuZXdlc3Quc2VxLCBsYXN0QXQ6IG5ld2VzdC5hdCB9IHNhdGlzZmllcyBDdXJzb3IpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEY1Q1x1NEUxQVx1RkYxQVx1NEVGQlx1NEY1NVx1NUYwMlx1NUUzOFx1OTBGRFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwQ1x1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NjVBRFx1MzAwMlxuICAgKiBAcGFyYW0gam9iIFx1NEY1Q1x1NEUxQVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xuICAgIGxldCBlcnJvciA9IGZhbHNlXG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGJhY2tmaWxsQ2hhdChqb2IpXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBlcnJvciA9IHRydWVcbiAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgZW1pdERvbmUoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIHJlYXNvbjogam9iLnJlYXNvbiwgZXJyb3IgfSlcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcbiAgICAgIHRhaWwgPSB0YWlsLnRoZW4oKCkgPT4gcnVuKGpvYikpXG4gICAgfSxcblxuICAgIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWQge1xuICAgICAgcHJvZ3Jlc3NDYnMucHVzaChjYilcbiAgICB9LFxuXG4gICAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgICBkb25lQ2JzLnB1c2goY2IpXG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCB0YWlsXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1NzY4NFx1NUMwRlx1OEJGQlx1NTE5OVx1NUMwMVx1ODhDNVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcbi8vXG4vLyBcdTRFMjRcdTRFMkFcdTY1ODdcdTRFRjZcdUZGMUFcbi8vICAgY3Vyc29ycy5qc29uICBcdTZCQ0ZcdTRGMUFcdThCRERcdTRFMDBcdTY4M0NcdTZFMzhcdTY4MDdcdUZGMENcdTVFNzNcdTk0RkFcdTYyMTAgeyBcImdyb3VwOjEyM1wiOiB7IGxhc3RNaWQsIGxhc3RTZXEsIGxhc3RBdCB9IH1cdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS4zXHVGRjA5XG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcbi8vXG4vLyBcdThCRkJcdTUxOTlcdTUzRTNcdTVGODRcdUZGMUFcdThGN0RcdTUxNjVcdTRFMDBcdTZCMjFcdThGREJcdTUxODVcdTVCNThcdUZGMENcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTY1NzRcdTRGNTNcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdUZGMDhjb3JlL3N0b3JlLnRzIFx1NzY4NCB3cml0ZUpzb25cdUZGMDlcdUZGMUJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgR2FwIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDdXJzb3JTdG9yZSB7XG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZFMzhcdTY4MDdcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWRcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTUxNjhcdTkwRThcdTZFMzhcdTY4MDdcdUZGMENcdTYzMDkgbGFzdEF0IFx1OTY0RFx1NUU4Rlx1RkYwOFx1NjcwMFx1OEZEMVx1NkQzQlx1OERDM1x1NTcyOFx1NTI0RFx1RkYwQ1x1NEY5Qlx1NUYwMFx1NjczQVx1NTZERVx1ODg2NVx1NjM5Mlx1NEYxOFx1NTE0OFx1N0VBN1x1RkYwOVx1MzAwMiAqL1xuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYXBTdG9yZSB7XG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxuICAvKiogXHU2RTA1XHU3QTdBXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU2Mzg5XHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXG4gIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cbnR5cGUgQ3Vyc29yRmlsZSA9IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG5cbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cbmludGVyZmFjZSBHYXBGaWxlIHtcbiAgZ2Fwcz86IHVua25vd25cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2RTM4XHU2ODA3XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZUN1cnNvcihyYXc6IHVua25vd24pOiBDdXJzb3Ige1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgbGFzdE1pZDogdHlwZW9mIHNyYy5sYXN0TWlkID09PSAnc3RyaW5nJyAmJiBzcmMubGFzdE1pZCAhPT0gJycgPyBzcmMubGFzdE1pZCA6IG51bGwsXG4gICAgbGFzdFNlcTogbnVtYmVyT3JOdWxsKHNyYy5sYXN0U2VxKSxcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHU2NTM2XHU3QTg0XHU2MjEwIEdhcFx1RkYwQ1x1N0YzQVx1NTE3M1x1OTUyRVx1NUI1N1x1NkJCNVx1NzY4NFx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOFx1OEZENFx1NTZERSBudWxsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3Qgc3JjID0gcmF3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLnJlYXNvbiAhPT0gJ3N0cmluZycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLmF0ICE9PSAnbnVtYmVyJyB8fCAhTnVtYmVyLmlzRmluaXRlKHNyYy5hdCkpIHJldHVybiBudWxsXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXG4gIHJldHVybiB7XG4gICAgY2hhdElkOiBzcmMuY2hhdElkLFxuICAgIGF0OiBzcmMuYXQsXG4gICAgcmVhc29uOiBzcmMucmVhc29uLFxuICAgIGZyb21NaWQ6IHR5cGVvZiBzcmMuZnJvbU1pZCA9PT0gJ3N0cmluZycgPyBzcmMuZnJvbU1pZCA6IG51bGwsXG4gICAgYmYsXG4gICAgZnJvbUF0OiBudW1iZXJPck51bGwoc3JjLmZyb21BdCksXG4gICAgdG9BdDogbnVtYmVyT3JOdWxsKHNyYy50b0F0KSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwN1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBjdXJzb3JzLmpzb25cdUZGMENcdTUzRDhcdTY2RjRcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkN1cnNvcnMob3B0aW9uczogU3RvcmVPcHRpb25zKTogQ3Vyc29yU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogQ3Vyc29yRmlsZSA9IHt9XG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEN1cnNvckZpbGU+KGZpbGUsIGZhbGxiYWNrKVxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTY1NzBcdTYzNkVcdUZGMUF3b3JrZXIgXHU2QkNGXHU5ODc1XHU5MEZEXHU4OTgxIGdldFx1RkYwQ1x1NEUwRFx1NzhCMFx1NzhDMVx1NzZEOFx1MzAwMiAqL1xuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMocmF3ID8/IHt9KSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKHZhbHVlKSlcblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGN1cnNvcnMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDdXJzb3I+ID0ge31cbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXG4gICAgd3JpdGVKc29uKGZpbGUsIG91dClcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZ2V0KGNoYXRJZDogc3RyaW5nKTogQ3Vyc29yIHwgbnVsbCB7XG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XG4gICAgICB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IoY3Vyc29yKSlcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4gdHJ1ZVxuICAgIH0sXG5cbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj4ge1xuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXG4gICAgfSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkdhcHMob3B0aW9uczogU3RvcmVPcHRpb25zKTogR2FwU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdnYXBzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxHYXBGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGdhcHMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTdGM0FcdTUzRTNcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcblxuICAvKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU3Njg0XHU3RjNBXHU1M0UzXHU1MjE3XHU4ODY4XHVGRjA4XHU2MzA5XHU4RkZEXHU1MkEwXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIGNvbnN0IGl0ZW1zOiBHYXBbXSA9IFtdXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcbiAgICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhdy5nYXBzKSB7XG4gICAgICBjb25zdCBnYXAgPSBub3JtYWxpemVHYXAodmFsdWUpXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGdhcHMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgcmVjb3JkKGdhcDogR2FwKTogdm9pZCB7XG4gICAgICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplR2FwKGdhcClcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cbiAgICAgIGl0ZW1zLnB1c2gobm9ybWFsaXplZClcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlciB7XG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcbiAgICAgIGZvciAobGV0IGkgPSBpdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBpZiAoaXRlbXNbaV0/LmNoYXRJZCAhPT0gY2hhdElkKSBjb250aW51ZVxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcbiAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICB9XG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHJlbW92ZWRcbiAgICB9LFxuXG4gICAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXSB7XG4gICAgICBjb25zdCBvdXQgPSBjaGF0SWQgPT09IHVuZGVmaW5lZCA/IFsuLi5pdGVtc10gOiBpdGVtcy5maWx0ZXIoKGdhcCkgPT4gZ2FwLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgZmVlZCBcdTVCNThcdTUwQThcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdUZGMENcdTYzMDlcdTU5MjlcdTUyMDZcdTcyNDcgYXBwZW5kLW9ubHlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEUwOVx1RkYxQVxyXG4vLyAgIC0gXHU0RTAwXHU4ODRDXHU0RTAwXHU2NzYxIEpTT05cdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvWVlZWS1NTS1ERC5qc29ubFx1RkYwQ1x1NjMwOVx1NTE5OVx1NTE2NVx1NjVGNlx1NTIzQlx1NTIwNlx1NzI0N1x1RkYxQlxyXG4vLyAgIC0gXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHU2NjJGXHU1MjMwXHU4RkJFXHU5ODdBXHU1RThGXHVGRjBDXHU4QkZCXHU1M0Q2XHU3QUVGXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NjM5Mlx1NUU4Rlx1RkYwOFx1NTZERVx1ODg2NVx1NEYxQVx1NjNEMlx1NTE2NVx1NjZGNFx1NjVFOVx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU1RTQyXHU3QjQ5IGtleSA9IGNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1RkYwQ1x1NTZERVx1ODg2NVx1NEUwRVx1NUI5RVx1NjVGNlx1NkQ0MVx1NUZDNVx1NzEzNlx1OTFDRFx1NTNFMFx1RkYxQlxyXG4vLyAgIC0gXHU1MTg1XHU1QjU4XHU3RjEzXHU1MUIyXHU2Mjc5XHU5MUNGXHU1MTk5XHVGRjA4MjAwbXMgXHU2MjE2IDUwIFx1Njc2MVx1RkYwOVx1RkYwQ2ZsdXNoIFx1OEQyM1x1NEVGQlx1NEVBNFx1N0VEOVx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcdUZGMUJcclxuLy8gICAtIFx1NTQyRlx1NTJBOFx1NjVGNlx1N0VEOVx1MzAwQ1x1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1MzAwRFx1NzY4NFx1NTIwNlx1NzI0N1x1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NUQyOVx1NkU4M1x1NzU1OVx1NEUwQlx1NzY4NFx1NTM0QVx1ODg0Q1x1NTQxRVx1NjM4OVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1RkYxQlxyXG4vLyAgIC0gXHU1MzU1XHU4RkRCXHU3QTBCXHU1MTk5XHU1MDQ3XHU4QkJFXHVGRjFBXHU1OTFBXHU1QjlFXHU0RjhCXHU0RjFBXHU2NDlFXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjBDXHU2NzJDXHU1QzQyXHU0RTBEXHU1MDVBXHU1MjA2XHU1RTAzXHU1RjBGXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSAnbm9kZTpjcnlwdG8nXHJcbmltcG9ydCB7XHJcbiAgY2xvc2VTeW5jLFxyXG4gIG1rZGlyU3luYyxcclxuICBvcGVuU3luYyxcclxuICByZWFkRmlsZVN5bmMsXHJcbiAgcmVhZGRpclN5bmMsXHJcbiAgcmVhZFN5bmMsXHJcbiAgcmVuYW1lU3luYyxcclxuICBzdGF0U3luYyxcclxuICB1bmxpbmtTeW5jLFxyXG4gIHdyaXRlRmlsZVN5bmMsXHJcbiAgd3JpdGVTeW5jLFxyXG59IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGFwcGVuZEZpbGUgfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBZmVlZC9ZWVlZLU1NLURELmpzb25sXHUzMDAyICovXHJcbmNvbnN0IFNIQVJEX1BBVFRFUk4gPSAvXlxcZHs0fS1cXGR7Mn0tXFxkezJ9XFwuanNvbmwkL1xyXG5cclxuLyoqIFx1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NTZERVx1NjUzRVx1NzY4NFx1NjcwMFx1OEZEMVx1NTkyOVx1NjU3MFx1MzAwMiAqL1xyXG5jb25zdCBJTkRFWF9EQVlTID0gMlxyXG5cclxuLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1N0I1Qlx1OTAwOVx1NzUyOFx1NzY4NFx1NEUwMFx1N0VDNFx1Njc2MVx1NEVGNlx1RkYwOFx1NTE2OFx1OTBFOFx1NTNFRlx1OTAwOVx1RkYwQ1x1OTBGRFx1N0VEOVx1NUMzMVx1NjYyRlx1NEVBNFx1OTZDNlx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlYWRPcHRpb25zIHtcclxuICAvKiogXHU4RDc3XHU1OUNCXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXHJcbiAgZnJvbUF0PzogbnVtYmVyXHJcbiAgLyoqIFx1N0VEM1x1Njc1Rlx1NEU4Qlx1NEVGNlx1NjVGNlx1OTVGNFx1RkYwOFx1NTQyQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHRvQXQ/OiBudW1iZXJcclxuICAvKiogXHU1M0VBXHU1M0Q2XHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NTQwRVx1NzY4NFx1NjcwMFx1NTQwRSBsaW1pdCBcdTY3NjFcdUZGMDhcdTUzNzNcdTMwMENcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBsaW1pdD86IG51bWJlclxyXG59XHJcblxyXG4vKiogZmVlZCBcdTUxRkFcdTUzRTNcdUZGMUFcdTUxOTlcdTUxNjVcdTMwMDFcdThCRkJcdTUzRDZcdTMwMDFcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTMwMDFcdTUyMzdcdTc2RDhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBGZWVkIHtcclxuICAvKiogXHU1QjlFXHU2NUY2XHU4REVGXHU1Rjg0XHVGRjFBXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkQ0XHU1NkRFXHU2NUIwXHU1ODlFXHU2NzYxXHU2NTcwXHVGRjA4XHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHU0RTBEXHU4QkExXHVGRjA5XHUzMDAyICovXHJcbiAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxyXG4gIC8qKiBcdTU2REVcdTg4NjVcdThERUZcdTVGODRcdUZGMUFcdTU0MENcdTRFMEFcdUZGMENcdThCRURcdTRFNDlcdTRFMEFcdTVGM0FcdThDMDNcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVDMzFcdThERjNcdThGQzdcdTMwMERcdTMwMDIgKi9cclxuICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU4QkZCXHU1M0Q2XHVGRjFBXHU1M0VBXHU2MzA5IGNoYXRJZCBcdThGQzdcdTZFRTRcdUZGMENcdThGOTNcdTUxRkFcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXHJcbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0cz86IFJlYWRPcHRpb25zKTogRmVlZFJlY29yZFtdXHJcbiAgLyoqIFx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1RkYxQVx1NjI4QVx1OEJFNVx1NEYxQVx1OEJERFx1OEJFNSBtaWQgXHU3Njg0XHU4ODRDXHU2NTM5XHU2MjEwIHJlY2FsbGVkOnRydWVcdUZGMENcdTUzOUZcdTY1ODdcdTRGRERcdTc1NTlcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cclxuICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdUZGMUFcdTkxQ0RcdTUxOTlcdTY1RTVcdTUyMDZcdTcyNDdcdTUyNTRcdTk2NjRcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTg4NENcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTk2NjRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+XHJcbiAgLyoqIFx1NjI4QVx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1ODQzRFx1NzZEOFx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1ODFFQVx1NTJBOFx1NjM5Mlx1OTYxRlx1RkYwQ1x1N0I0OVx1NzY4NFx1NjYyRlx1OTYxRlx1NTIxN1x1NUMzRVx1RkYwOVx1MzAwMiAqL1xyXG4gIGZsdXNoKCk6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU0RjUzXHU2OEMwXHU2NTcwXHU1QjU3XHVGRjFBXHU4QkZCXHU1M0Q2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHU2NTcwXHUzMDAxXHU2NzJBXHU4NDNEXHU3NkQ4XHU2NzYxXHU2NTcwXHUzMDAxXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RTJBXHU2NTcwXHUzMDAyICovXHJcbiAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH1cclxuICAvKiogXHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHU1RTc2XHU1RjNBXHU1MjM2IGZsdXNoXHVGRjBDXHU0RTRCXHU1NDBFXHU0RTBEXHU1MThEXHU1MTk5XHU3NkQ4XHUzMDAyICovXHJcbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwIGZlZWQgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgT3BlbkZlZWRPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NUU1XHU1MjA2XHU3MjQ3XHU1QjlFXHU5NjQ1XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9mZWVkLyBcdTRFMEJcdTMwMDIgKi9cclxuICBkYXRhRGlyOiBzdHJpbmdcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA4XHU1MjA2XHU3MjQ3XHU2NUU1XHU2NzFGXHUzMDAxXHU0RkREXHU3NTU5XHU2NzFGXHU5MEZEXHU5NzYwXHU1QjgzXHVGRjA5XHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1MzAwMiAqL1xyXG4gIGZsdXNoSW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdGMTNcdTUxQjJcdTUyMzBcdTU5MUFcdTVDMTFcdTY3NjFcdTdBQ0JcdTUzNzNcdTUyMzdcdTc2RDhcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBmbHVzaFRocmVzaG9sZD86IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgMzBcdUZGMUJcdThEODVcdTY3MUZcdTU3MjhcdTU0MkZcdTUyQThcdTU0OENcdThERThcdTU5MjlcdTY1RjZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICByZXRlbnRpb25EYXlzPzogbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTIzN1x1NzZEOFx1NTkzMVx1OEQyNVx1MzAwMVx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1N0YxM1x1NTFCMlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1RkYxQVx1NUUyNlx1NEUwQVx1NTE5OVx1NTE2NVx1NUY1M1x1NTkyOVx1RkYwQ1x1NEZERFx1OEJDMVx1OERFOFx1NTkyOSBmbHVzaCBcdTRFQ0RcdTgwRkRcdTUyMDZcdTUyMzBcdTZCNjNcdTc4NkVcdTUyMDZcdTcyNDdcdTMwMDIgKi9cclxuaW50ZXJmYWNlIFBlbmRpbmcge1xyXG4gIHJlYzogRmVlZFJlY29yZFxyXG4gIGRheTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMUFjaGF0SWQgKyAnIycgKyAobWlkIHx8IHNlcSB8fCBzaGExKGF0fHVpZHx0ZXh0KSlcdTMwMDJcclxuICogXHU0RTA5XHU3RUE3XHU1NkRFXHU5MDAwXHU0RkREXHU4QkMxXHUzMDBDbWlkIFx1N0YzQVx1NTkzMVx1OTAwMCBzZXFcdUZGMENcdTRFMjRcdTgwMDVcdTkwRkRcdTdGM0FcdTU5MzFcdTkwMDBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIHJlYyBmZWVkIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVFNDJcdTdCNDlcdTk1MkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBpZGVtcG90ZW5jeUtleShyZWM6IEZlZWRSZWNvcmQpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGlkID1cclxuICAgIHJlYy5taWQgfHxcclxuICAgIChyZWMuc2VxICE9PSBudWxsID8gU3RyaW5nKHJlYy5zZXEpIDogY3JlYXRlSGFzaCgnc2hhMScpLnVwZGF0ZShgJHtyZWMuYXR9fCR7cmVjLnVpZH18JHtyZWMudGV4dH1gKS5kaWdlc3QoJ2hleCcpKVxyXG4gIHJldHVybiBgJHtyZWMuY2hhdElkfSMke2lkfWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1NjgzQ1x1NUYwRlx1NTMxNlx1NjIxMFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1RkYwOHl5eXktTU0tZGRcdUZGMDlcdUZGMENcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY3MkNcdTU3MzBcdTY1RTVcdTY3MUZcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRheUtleSh0czogbnVtYmVyKTogc3RyaW5nIHtcclxuICBjb25zdCBkID0gbmV3IERhdGUodHMpXHJcbiAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGQuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkLmdldERhdGUoKSl9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU4OUUzXHU2NzkwXHU0RTAwXHU4ODRDIEpTT05MXHVGRjFCXHU3QTdBXHU4ODRDXHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU0RTBEXHU3Qjk3XHU1NzRGXHU4ODRDXHVGRjBDXHU3RUQzXHU2Nzg0XHU0RTBEXHU1QkY5XHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU3Qjk3XHU1NzRGXHU4ODRDXHUzMDAyXHJcbiAqIEBwYXJhbSBsaW5lIFx1NEUwMFx1ODg0Q1x1NTM5Rlx1NjU4N1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCQjBcdTVGNTVcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcGFyc2VMaW5lKGxpbmU6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsIHtcclxuICBpZiAobGluZS50cmltKCkgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IEpTT04ucGFyc2UobGluZSkgYXMgRmVlZFJlY29yZFxyXG4gICAgaWYgKHZhbHVlICYmIHR5cGVvZiB2YWx1ZS5jaGF0SWQgPT09ICdzdHJpbmcnICYmIHR5cGVvZiB2YWx1ZS5hdCA9PT0gJ251bWJlcicpIHJldHVybiB2YWx1ZVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU2NjJGXHU1RDI5XHU2RTgzXHU1NDBFXHU3Njg0XHU2QjYzXHU1RTM4XHU3M0IwXHU4QzYxXHVGRjBDXHU0RUE0XHU3RUQ5XHU4QzAzXHU3NTI4XHU2NUI5XHU4QkExXHU2NTcwXHJcbiAgfVxyXG4gIHJldHVybiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyNTNcdTVGMDAgZmVlZFx1RkYxQVx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1MzAwMVx1NkUwNVx1NzQwNlx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1MzAwMVx1OTFDRFx1NjUzRVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgT3BlbkZlZWRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIGZlZWQgXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gb3BlbkZlZWQob3B0aW9uczogT3BlbkZlZWRPcHRpb25zKTogRmVlZCB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBmbHVzaEludGVydmFsTXMgPSBvcHRpb25zLmZsdXNoSW50ZXJ2YWxNcyA/PyAyMDBcclxuICBjb25zdCBmbHVzaFRocmVzaG9sZCA9IG9wdGlvbnMuZmx1c2hUaHJlc2hvbGQgPz8gNTBcclxuICBjb25zdCByZXRlbnRpb25EYXlzID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5yZXRlbnRpb25EYXlzID8/IDMwKVxyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgZmVlZERpciA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZmVlZCcpXHJcbiAgbWtkaXJTeW5jKGZlZWREaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcblxyXG4gIC8qKiBcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMUFcdTUzRUFcdTRGRERcdTc1NTlcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODQga2V5XHVGRjBDXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU2NTNFXHU5MUNEXHU1RUZBXHUzMDAyICovXHJcbiAgY29uc3QgaW5kZXggPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gIC8qKiBcdTVGODVcdTUxOTlcdTdGMTNcdTUxQjJcdTMwMDIgKi9cclxuICBjb25zdCBidWZmZXI6IFBlbmRpbmdbXSA9IFtdXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTE5OVx1NTE2NVx1NzhDMVx1NzZEOFx1NzY4NFx1NEUwMFx1NjI3OVx1RkYwOFx1OEJGQlx1NTNENlx1NjVGNlx1ODk4MVx1NTQwOFx1NUU3Nlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTIxQSBmbHVzaCBcdTVDMzFcdTMwMENcdTZEODhcdTU5MzFcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBpbmZsaWdodDogRmVlZFJlY29yZFtdID0gW11cclxuICAvKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHVGRjA4ZmlsZSNsaW5lIFx1NTNCQlx1OTFDRFx1RkYwQ1x1OTFDRFx1NTkwRCByZWFkIFx1NEUwRFx1OTFDRFx1NTkwRFx1OEJBMVx1NjU3MFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGJhZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gIC8qKiBcdTUxOTlcdTUxNjVcdTkwMTRcdTRFMkRcdTg4QUJcdTY0QTRcdTU2REVcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTdCNDlcdThGRDlcdTYyNzlcdTUxOTlcdTVCOENcdTUxOERcdTg4NjVcdTU4OTNcdTc4OTFcdTMwMDIgKi9cclxuICBjb25zdCBwZW5kaW5nUmVjYWxsID0gbmV3IE1hcDxzdHJpbmcsIHsgY2hhdElkOiBzdHJpbmc7IG1pZDogc3RyaW5nIH0+KClcclxuICAvKiogXHU1MTk5XHU3NkQ4XHU5NjFGXHU1MjE3XHVGRjFBXHU2MjQwXHU2NzA5XHU2Mjc5XHU2QjIxXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU0RkREXHU4QkMxXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHUzMDAyICovXHJcbiAgbGV0IHdyaXRpbmc6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdTUzRTVcdTY3QzRcdTMwMDIgKi9cclxuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgY2xvc2VkID0gZmFsc2VcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjE3XHU1MUZBXHU1RjUzXHU1MjREXHU2MjQwXHU2NzA5XHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjA4XHU1MzQ3XHU1RThGID0gXHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NTg3XHU0RUY2XHU1NDBEXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2hhcmROYW1lcygpOiBzdHJpbmdbXSB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZmVlZERpcilcclxuICAgICAgICAuZmlsdGVyKChuYW1lKSA9PiBTSEFSRF9QQVRURVJOLnRlc3QobmFtZSkpXHJcbiAgICAgICAgLnNvcnQoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiBbXVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU0RTAwXHU0RTJBXHU2NUU1XHU1MjA2XHU3MjQ3XHU3Njg0XHU1MTY4XHU5MEU4XHU4ODRDXHVGRjA4XHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU1RjUzXHU3QTdBXHU2NTg3XHU0RUY2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4ODRDXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVhZFNoYXJkKG5hbWU6IHN0cmluZyk6IHN0cmluZ1tdIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiByZWFkRmlsZVN5bmMoam9pbihmZWVkRGlyLCBuYW1lKSwgJ3V0ZjgnKS5zcGxpdCgnXFxuJylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gW11cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEZERFx1OEJDMVx1NTIwNlx1NzI0N1x1NEVFNVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1RkYxQVx1NUQyOVx1NkU4M1x1NTNFRlx1ODBGRFx1NzU1OVx1NEUwQlx1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1NzY4NFx1NTM0QVx1ODg0Q1x1RkYwQ1x1OTFDRFx1NTQyRlx1NTQwRVx1NjVCMFx1OEJCMFx1NUY1NVx1NEYxQVx1NzZGNFx1NjNBNVx1N0M5OFx1NTcyOFx1NUI4M1x1NTQwRVx1OTc2Mlx1RkYwQ1xyXG4gICAqIFx1OEZERVx1NUUyNlx1NjI4QVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1NEU1Rlx1NTNEOFx1NjIxMFx1NTc0Rlx1ODg0Q1x1ODAwQ1x1NkMzOFx1NEU0NVx1NEUyMlx1NTkzMVx1MzAwMlx1OEZEOVx1OTFDQ1x1NTNFQVx1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1NEUwRFx1NjUzOVx1NTJBOFx1NEVGQlx1NEY1NVx1NURGMlx1NjcwOVx1NTE4NVx1NUJCOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXHJcbiAgICBsZXQgZmQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBzaXplID0gc3RhdFN5bmMocGF0aCkuc2l6ZVxyXG4gICAgICBpZiAoc2l6ZSA9PT0gMCkgcmV0dXJuXHJcbiAgICAgIGZkID0gb3BlblN5bmMocGF0aCwgJ3IrJylcclxuICAgICAgY29uc3QgbGFzdCA9IEJ1ZmZlci5hbGxvYygxKVxyXG4gICAgICByZWFkU3luYyhmZCwgbGFzdCwgMCwgMSwgc2l6ZSAtIDEpXHJcbiAgICAgIGlmIChsYXN0WzBdID09PSAweDBhKSByZXR1cm5cclxuICAgICAgd3JpdGVTeW5jKGZkLCAnXFxuJywgc2l6ZSlcclxuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0NyAke25hbWV9IFx1NjcyQlx1NUMzRVx1N0YzQVx1NjM2Mlx1ODg0Q1x1RkYwOFx1NzU5MVx1NEYzQ1x1NUQyOVx1NkU4M1x1NTM0QVx1ODg0Q1x1RkYwOVx1RkYwQ1x1NURGMlx1ODg2NVx1NjM2Mlx1ODg0Q1x1OTY5NFx1NzlCQlx1RkYwQ1x1OEJGQlx1NTNENlx1NjVGNlx1NEYxQVx1OERGM1x1OEZDN1x1OEJFNVx1ODg0Q2ApXHJcbiAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1ODg2NVx1NjM2Mlx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIGlmIChmZCAhPT0gbnVsbCkgY2xvc2VTeW5jKGZkKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU5NjY0XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU2NzFGXHU3Njg0XHU2NUU1XHU1MjA2XHU3MjQ3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IGtlZXAgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCByZXRlbnRpb25EYXlzOyBpICs9IDEpIGtlZXAuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcclxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgaWYgKGtlZXAuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oZmVlZERpciwgbmFtZSkpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDdcdTUyMjBcdTk2NjRcdTU5MzFcdThEMjVcdUZGMENcdTRGRERcdTc1NTlcdUZGMUEke25hbWV9YClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0XHU1MjA2XHU3MjQ3XHVGRjBDXHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjA4XHU1NzRGXHU4ODRDXHU4REYzXHU4RkM3XHVGRjBDXHU0RTBEXHU1NDRBXHU4QjY2XHU1MjM3XHU1QzRGXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVidWlsZEluZGV4KCk6IHZvaWQge1xyXG4gICAgY29uc3QgcmVjZW50ID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgSU5ERVhfREFZUzsgaSArPSAxKSByZWNlbnQuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcclxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgaWYgKCFyZWNlbnQuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHJlYWRTaGFyZChuYW1lKSkge1xyXG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgIGlmIChyZWMpIGluZGV4LmFkZChpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU3MjhcdTY1RTVcdTUyMDZcdTcyNDdcdTkxQ0NcdTYyN0VcdTUyMzBcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTVFNzZcdTYyOEEgcmVjYWxsZWQgXHU2NTM5XHU2MjEwIHRydWVcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBtaWQgXHU2RDg4XHU2MDZGIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU1RTc2XHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwYXRjaFNoYXJkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKS5yZXZlcnNlKCkpIHtcclxuICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgICAgbGV0IHRleHQ6IHN0cmluZ1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMocGF0aCwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICBjb250aW51ZVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcclxuICAgICAgbGV0IGhpdCA9IGZhbHNlXHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcclxuICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cclxuICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8ICFsaW5lLmluY2x1ZGVzKG1pZCkpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgaWYgKCFyZWMgfHwgcmVjLmNoYXRJZCAhPT0gY2hhdElkIHx8IHJlYy5taWQgIT09IG1pZCkgY29udGludWVcclxuICAgICAgICBpZiAocmVjLnJlY2FsbGVkKSByZXR1cm4gdHJ1ZVxyXG4gICAgICAgIGxpbmVzW2ldID0gSlNPTi5zdHJpbmdpZnkoeyAuLi5yZWMsIHJlY2FsbGVkOiB0cnVlIH0pXHJcbiAgICAgICAgaGl0ID0gdHJ1ZVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghaGl0KSBjb250aW51ZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHRtcCA9IGAke3BhdGh9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICAgICAgICB3cml0ZUZpbGVTeW5jKHRtcCwgbGluZXMuam9pbignXFxuJyksICd1dGY4JylcclxuICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTA1Q1x1NjM4OVx1NUI5QVx1NjVGNlx1NTY2OFx1RkYwOFx1NTIzN1x1NzZEOFx1NTI0RFx1NTE0OFx1NTA1Q1x1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1NTkwRFx1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFyVGltZXIoKTogdm9pZCB7XHJcbiAgICBpZiAodGltZXIgPT09IG51bGwpIHJldHVyblxyXG4gICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgdGltZXIgPSBudWxsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVCODlcdTYzOTJcdTRFMDBcdTZCMjFcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdUZGMDhcdTVERjJcdTY3MDlcdTVCOUFcdTY1RjZcdTU2NjhcdTVDMzFcdTRFMERcdTkxQ0RcdTU5MERcdTVCODlcdTYzOTJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzY2hlZHVsZUZsdXNoKCk6IHZvaWQge1xyXG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSByZXR1cm5cclxuICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB2b2lkIGZsdXNoKClcclxuICAgIH0sIGZsdXNoSW50ZXJ2YWxNcylcclxuICAgIHRpbWVyLnVucmVmPy4oKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1RjAwXHU0RTAwXHU0RTJBXHU1MTk5XHU2Mjc5XHU2QjIxXHVGRjFBXHU1NDBDXHU2QjY1XHU2MjhBXHU3RjEzXHU1MUIyXHU2MzJBXHU1MjMwIGluZmxpZ2h0XHVGRjBDXHU1MThEXHU2MzkyXHU4RkRCXHU0RTMyXHU4ODRDXHU1MTk5XHU3Njg0XHU5NjFGXHU1MjE3XHUzMDAyXHJcbiAgICogXHU1NDBDXHU2QjY1XHU2MzJBXHU4RDcwXHU3Njg0XHU1OTdEXHU1OTA0XHU2NjJGIHN0YXRzKCkuYnVmZmVyZWQgXHU3QUNCXHU1MjNCXHU1RjUyXHU5NkY2XHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBFXHU5NzYyXHU2NzdGXHU5MEZEXHU0RTBEXHU3NTI4XHU3QjQ5IElPXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2MzkyXHU5NjFGXHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydEJhdGNoKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY2xlYXJUaW1lcigpXHJcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHdyaXRpbmdcclxuICAgIGNvbnN0IGJhdGNoID0gYnVmZmVyLnNwbGljZSgwLCBidWZmZXIubGVuZ3RoKVxyXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGJhdGNoKSBpbmZsaWdodC5wdXNoKGl0ZW0ucmVjKVxyXG5cclxuICAgIGNvbnN0IGJ5RGF5ID0gbmV3IE1hcDxzdHJpbmcsIHN0cmluZ1tdPigpXHJcbiAgICBmb3IgKGNvbnN0IHsgcmVjLCBkYXkgfSBvZiBiYXRjaCkge1xyXG4gICAgICBjb25zdCBsaW5lID0gSlNPTi5zdHJpbmdpZnkocmVjKVxyXG4gICAgICBjb25zdCBsaW5lcyA9IGJ5RGF5LmdldChkYXkpXHJcbiAgICAgIGlmIChsaW5lcyA9PT0gdW5kZWZpbmVkKSBieURheS5zZXQoZGF5LCBbbGluZV0pXHJcbiAgICAgIGVsc2UgbGluZXMucHVzaChsaW5lKVxyXG4gICAgfVxyXG5cclxuICAgIC8qKiBcdTRFMDBcdTYyNzlcdTUxOTlcdTVCOENcdUZGMDhcdTYyMTBcdTUyOUZcdTYyMTZcdTU5MzFcdThEMjVcdUZGMDlcdTkwRkRcdTg5ODFcdTYyOEFcdTVCODNcdTRFQ0UgaW5mbGlnaHQgXHU2NDU4XHU2Mzg5XHUzMDAyICovXHJcbiAgICBjb25zdCBzZXR0bGUgPSAoKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgeyByZWMgfSBvZiBiYXRjaCkge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gaW5mbGlnaHQuaW5kZXhPZihyZWMpXHJcbiAgICAgICAgaWYgKGF0ID49IDApIGluZmxpZ2h0LnNwbGljZShhdCwgMSlcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIC8qKiBcdTc3MUZcdTZCNjNcdTUxOTlcdTc2RDhcdUZGMUFcdTYzMDlcdTU5MjlcdThGRkRcdTUyQTBcdUZGMUJcdTU5MzFcdThEMjVcdTUyMTlcdTYyOEFcdThGRDlcdTRFMDBcdTYyNzlcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdTdCNDlcdTRFMEJcdTZCMjFcdTMwMDIgKi9cclxuICAgIGNvbnN0IHdyaXRlID0gYXN5bmMgKCk6IFByb21pc2U8dm9pZD4gPT4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGZvciAoY29uc3QgW2RheSwgbGluZXNdIG9mIGJ5RGF5KSB7XHJcbiAgICAgICAgICBhd2FpdCBhcHBlbmRGaWxlKGpvaW4oZmVlZERpciwgYCR7ZGF5fS5qc29ubGApLCBsaW5lcy5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcclxuICAgICAgICB9XHJcbiAgICAgICAgaWYgKHBlbmRpbmdSZWNhbGwuc2l6ZSA+IDApIHtcclxuICAgICAgICAgIGZvciAoY29uc3QgeyBjaGF0SWQsIG1pZCB9IG9mIHBlbmRpbmdSZWNhbGwudmFsdWVzKCkpIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXHJcbiAgICAgICAgICBwZW5kaW5nUmVjYWxsLmNsZWFyKClcclxuICAgICAgICB9XHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGJ1ZmZlci51bnNoaWZ0KC4uLmJhdGNoKVxyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUxOTlcdTc2RDhcdTU5MzFcdThEMjVcdUZGMEMke2JhdGNoLmxlbmd0aH0gXHU2NzYxXHU2NTNFXHU1NkRFXHU3RjEzXHU1MUIyXHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgICAgfSBmaW5hbGx5IHtcclxuICAgICAgICBzZXR0bGUoKVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgd3JpdGluZyA9IHdyaXRpbmcudGhlbih3cml0ZSwgd3JpdGUpXHJcbiAgICByZXR1cm4gd3JpdGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjM3XHU3NkQ4XHVGRjFBXHU2MjhBXHU1RjUzXHU1MjREXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU0RUE0XHU3RUQ5XHU1MTk5XHU5NjFGXHU1MjE3XHVGRjBDXHU1RTc2XHU3QjQ5XHU5NjFGXHU1MjE3XHU4REQxXHU1QjhDXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBmbHVzaCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IHRhaWwgPSBzdGFydEJhdGNoKClcclxuICAgIGF3YWl0IHRhaWxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTE5OVx1NTE2NVx1NEUwMFx1NjI3OVx1OEJCMFx1NUY1NVx1RkYxQVx1NjMwOVx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNCQlx1OTFDRFx1NTQwRVx1OEZEQlx1N0YxM1x1NTFCMlx1RkYwQ1x1OEZCRVx1NTIzMFx1OTYwOFx1NTAzQ1x1N0FDQlx1NTM3M1x1NUYwMFx1NjI3OVx1NkIyMVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZWNzIFx1NUY4NVx1NTE5OVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1NzY4NFx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHB1c2gocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgIGxldCBhZGRlZCA9IDBcclxuICAgIGZvciAoY29uc3QgcmVjIG9mIHJlY3MpIHtcclxuICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxyXG4gICAgICBpZiAoaW5kZXguaGFzKGtleSkpIGNvbnRpbnVlXHJcbiAgICAgIGluZGV4LmFkZChrZXkpXHJcbiAgICAgIGJ1ZmZlci5wdXNoKHsgcmVjLCBkYXk6IGRheUtleShub3coKSkgfSlcclxuICAgICAgYWRkZWQgKz0gMVxyXG4gICAgfVxyXG4gICAgaWYgKGFkZGVkID09PSAwKSByZXR1cm4gMFxyXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPj0gZmx1c2hUaHJlc2hvbGQpIHZvaWQgc3RhcnRCYXRjaCgpXHJcbiAgICBlbHNlIHNjaGVkdWxlRmx1c2goKVxyXG4gICAgcmV0dXJuIGFkZGVkXHJcbiAgfVxyXG5cclxuICAvLyBcdTU0MkZcdTUyQThcdTk4N0FcdTVFOEZcdUZGMUFcdTUxNDhcdTZFMDVcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdUZGMENcdTUxOERcdTdFRDlcdTZCOEJcdTc1NTlcdTc2ODRcdTU3NEZcdTVDM0VcdTVERjRcdTg4NjVcdTYzNjJcdTg4NENcdUZGMENcdTY3MDBcdTU0MEVcdTkxQ0RcdTVFRkFcdTdEMjJcdTVGMTVcdUZGMDhcdTkwN0ZcdTUxNERcdTYyOEFcdTlBNkNcdTRFMEFcdTg5ODFcdTUyMjBcdTc2ODRcdTUyMDZcdTcyNDdcdThCRkJcdThGREJcdTUxODVcdTVCNThcdUZGMDlcdTMwMDJcclxuICBjbGVhbnVwKClcclxuICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSBlbnN1cmVUcmFpbGluZ05ld2xpbmUobmFtZSlcclxuICByZWJ1aWxkSW5kZXgoKVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XHJcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXHJcbiAgICB9LFxyXG5cclxuICAgIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XHJcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXHJcbiAgICB9LFxyXG5cclxuICAgIHJlYWQoY2hhdElkOiBzdHJpbmcsIG9wdHM6IFJlYWRPcHRpb25zID0ge30pOiBGZWVkUmVjb3JkW10ge1xyXG4gICAgICBjb25zdCBzZWVuID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3V0OiBGZWVkUmVjb3JkW10gPSBbXVxyXG5cclxuICAgICAgLyoqIFx1NTQwOFx1NkQ0MVx1NzUyOFx1RkYxQVx1Njc2MVx1NEVGNlx1NTQ3RFx1NEUyRFx1NEUxNFx1NkNBMVx1OTFDRFx1NTkwRFx1NjI0RFx1NjUzNlx1OEZEQlx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gICAgICBjb25zdCB0YWtlID0gKHJlYzogRmVlZFJlY29yZCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVyblxyXG4gICAgICAgIGlmIChvcHRzLmZyb21BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA8IG9wdHMuZnJvbUF0KSByZXR1cm5cclxuICAgICAgICBpZiAob3B0cy50b0F0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0ID4gb3B0cy50b0F0KSByZXR1cm5cclxuICAgICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXHJcbiAgICAgICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVyblxyXG4gICAgICAgIHNlZW4uYWRkKGtleSlcclxuICAgICAgICBvdXQucHVzaChyZWMpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgICBjb25zdCBsaW5lcyA9IHJlYWRTaGFyZChuYW1lKVxyXG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcclxuICAgICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxyXG4gICAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCBsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICAgIGlmIChyZWMgPT09IG51bGwpIHtcclxuICAgICAgICAgICAgYmFkS2V5cy5hZGQoYCR7bmFtZX06JHtpfWApXHJcbiAgICAgICAgICAgIGNvbnRpbnVlXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICB0YWtlKHJlYylcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHRha2UocmVjKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYnVmZmVyKSB0YWtlKGl0ZW0ucmVjKVxyXG5cclxuICAgICAgb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxyXG4gICAgICByZXR1cm4gb3B0cy5saW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBvcHRzLmxpbWl0ID8gb3V0LnNsaWNlKC1vcHRzLmxpbWl0KSA6IG91dFxyXG4gICAgfSxcclxuXHJcbiAgICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGJ1ZmZlcikge1xyXG4gICAgICAgIGlmIChyZWMucmVjLmNoYXRJZCA9PT0gY2hhdElkICYmIHJlYy5yZWMubWlkID09PSBtaWQpIHtcclxuICAgICAgICAgIHJlYy5yZWMucmVjYWxsZWQgPSB0cnVlXHJcbiAgICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLm1pZCA9PT0gbWlkKSB7XHJcbiAgICAgICAgICByZWMucmVjYWxsZWQgPSB0cnVlXHJcbiAgICAgICAgICBwZW5kaW5nUmVjYWxsLnNldChgJHtjaGF0SWR9IyR7bWlkfWAsIHsgY2hhdElkLCBtaWQgfSlcclxuICAgICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+IHtcclxuICAgICAgLy8gXHU1MTQ4XHU3QjQ5XHU1MTk5XHU5NjFGXHU1MjE3XHU2MzkyXHU3QTdBXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1MTk5XHU1MjA2XHU3MjQ3XHU1NDBFXHU4RkQ4XHU2NzA5XHU2NUU3XHU2Mjc5XHU2QjIxXHU2MjhBXHU4ODRDXHU1MTk5XHU1NkRFXHU2NzY1XHJcbiAgICAgIGF3YWl0IGZsdXNoKClcclxuICAgICAgbGV0IHJlbW92ZWQgPSAwXHJcblxyXG4gICAgICAvKipcclxuICAgICAgICogXHU0RUNFXHU1MTg1XHU1QjU4XHU5MUNDXHU2NDU4XHU2Mzg5XHU0RTAwXHU2NzYxXHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU1RTc2XHU1NDBDXHU2QjY1XHU1MjIwXHU2Mzg5XHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU5MUNDXHU3Njg0IGtleVx1MzAwMlxyXG4gICAgICAgKiBAcGFyYW0gcmVjIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAgICAgKiBAcmV0dXJucyBcdTY0NThcdTYzODlcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgZHJvcCA9IChyZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuID0+IHtcclxuICAgICAgICBpZiAocmVjLmNoYXRJZCAhPT0gY2hhdElkKSByZXR1cm4gZmFsc2VcclxuICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcclxuICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9XHJcblxyXG4gICAgICBmb3IgKGxldCBpID0gYnVmZmVyLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgY29uc3QgaXRlbSA9IGJ1ZmZlcltpXVxyXG4gICAgICAgIGlmIChpdGVtICE9PSB1bmRlZmluZWQgJiYgZHJvcChpdGVtLnJlYykpIGJ1ZmZlci5zcGxpY2UoaSwgMSlcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gaW5mbGlnaHQubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBjb25zdCByZWMgPSBpbmZsaWdodFtpXVxyXG4gICAgICAgIGlmIChyZWMgIT09IHVuZGVmaW5lZCAmJiBkcm9wKHJlYykpIGluZmxpZ2h0LnNwbGljZShpLCAxKVxyXG4gICAgICB9XHJcblxyXG4gICAgICAvLyBcdTkwMTBcdTUyMDZcdTcyNDdcdTkxQ0RcdTUxOTlcdUZGMUFcdThGQzdcdTZFRTRcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTg4NENcdUZGMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMENcdTRFMkRcdTY1QURcdTRFMERcdTRGMUFcdTc1NTlcdTRFMEJcdTUzNEFcdTUyMjBcdTcyQjZcdTYwMDFcclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXHJcbiAgICAgICAgbGV0IHRleHQ6IHN0cmluZ1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIGNvbnRpbnVlXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcclxuICAgICAgICBjb25zdCBrZXB0OiBzdHJpbmdbXSA9IFtdXHJcbiAgICAgICAgbGV0IGhpdCA9IGZhbHNlXHJcbiAgICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGxpbmVzKSB7XHJcbiAgICAgICAgICBpZiAobGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxyXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgICBpZiAocmVjICE9PSBudWxsICYmIHJlYy5jaGF0SWQgPT09IGNoYXRJZCkge1xyXG4gICAgICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgICAgICAgY29udGludWVcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGtlcHQucHVzaChsaW5lKVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAoIWhpdCkgY29udGludWVcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9LXJtYFxyXG4gICAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGtlcHQubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXHJcbiAgICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcclxuICAgICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTZFMDVcdTk2NjQgJHtjaGF0SWR9IFx1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHJlbW92ZWRcclxuICAgIH0sXHJcblxyXG4gICAgZmx1c2gsXHJcblxyXG4gICAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBiYWRMaW5lczogYmFkS2V5cy5zaXplLCBidWZmZXJlZDogYnVmZmVyLmxlbmd0aCwgZmlsZXM6IHNoYXJkTmFtZXMoKS5sZW5ndGggfVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgaWYgKGNsb3NlZCkgcmV0dXJuXHJcbiAgICAgIGNsb3NlZCA9IHRydWVcclxuICAgICAgY2xlYXJUaW1lcigpXHJcbiAgICAgIGF3YWl0IGZsdXNoKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMUFcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTc4QjBcdThGREVcdTYzQTVcdTVDNDJcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My41XHVGRjFBXHJcbi8vICAgb25FdmVudChldik6XHJcbi8vICAgICAxLiBcdTg5RTNcdTY3OTAgY2hhdElkXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHVGRjFCXHU2NEE0XHU1NkRFXHU5MDFBXHU3N0U1XHU2MzA5XHU3RkE0XHU2MjE2XHU1OTdEXHU1M0NCXHVGRjA5XHJcbi8vICAgICAyLiBcdTY3RTVcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUFcdTY1RTBcdThCRkJcdTY3NDNcdTk2NTAgXHUyMTkyIFx1NzZGNFx1NjNBNSByZXR1cm5cdUZGMDhcdTRFMERcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDlcclxuLy8gICAgIDMuIFx1Nzg2Q1x1OEZDN1x1NkVFNFx1RkYxQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1MzAwMVx1N0E3QVx1NkQ4OFx1NjA2RlxyXG4vLyAgICAgNC4gZmVlZC5hcHBlbmQgXHU4NDNEXHU3NkQ4XHVGRjBDXHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHVGRjA4XHU5NzVFXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA5XHU2MjREIGRpc3BhdGNoXHJcbi8vXHJcbi8vIHJlcXVlc3QgXHU3QzdCXHU0RThCXHU0RUY2XHU1M0VBXHU2MTFGXHU3N0U1XHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA4XHU1NDBDXHU2MTBGL1x1NjJEMlx1N0VERFx1NUZDNVx1OTg3Qlx1NzUzMVx1NEUzQlx1NEVCQVx1NjYzRVx1NUYwRlx1NjMwN1x1NEVFNFx1NjIxNlx1NUJBMVx1NjI3OVx1ODlFNlx1NTNEMVx1RkYwOVx1RkYxQlxyXG4vLyBub3RpY2UgXHU3QzdCXHU1M0VBXHU1OTA0XHU3NDA2XHU2NEE0XHU1NkRFXHVGRjBDXHU2NTM5XHU2MjEwXHU1ODkzXHU3ODkxXHVGRjBDXHU0RTBEXHU2NUIwXHU1ODlFXHU4ODRDXHUzMDAyXHJcbi8vIFx1NjExRlx1NzdFNVx1NUM0Mlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1OEZDN1x1NkVFNFx1RkYwOFx1NTkzNFx1ODg1NFx1MzAwMVx1OEZERVx1NTNEMVx1NTQwOFx1NUU3Nlx1NUM1RVx1NEU4RVx1N0YxNlx1NjM5Mlx1NUM0Mlx1RkYwOVx1RkYwQ1x1NEY0Nlx1Njc0M1x1OTY1MFx1NUM1RVx1NEU4RVx1NTFDNlx1NTE2NVx1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1OEZEOVx1NEUwMFx1NUM0Mlx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4uL2NvcmUvc3RvcmUvYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcclxuaW1wb3J0IHsgdG9GZWVkUmVjb3JkIH0gZnJvbSAnLi4vb25lYm90L2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzIHtcclxuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXHJcbiAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogZmVlZFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODQzRFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIFx1NzUxRlx1NjIxMCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NjNBNVx1NTcyOFx1OEZEOVx1OTFDQ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoOiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmdcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU0RTJBXHU0RThCXHU0RUY2XHU1OTA0XHU3NDA2XHU1RjAyXHU1RTM4XHU2NUY2XHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU2MjUzXHU2NUFEXHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTg5RTNcdTY3OTBcdTYyMTBcdTRGMUFcdThCREQgaWRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdUZGMDhcdTVGQzNcdThERjNcdTdCNDlcdUZGMDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5JyAvIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGNoYXRJZE9mKGV2OiBPbmVib3RFdmVudCk6IHN0cmluZyB8IG51bGwge1xyXG4gIGNvbnN0IGdyb3VwSWQgPSBldi5ncm91cF9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lmdyb3VwX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYuZ3JvdXBfaWQpXHJcbiAgY29uc3QgdXNlcklkID0gZXYudXNlcl9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2LnVzZXJfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi51c2VyX2lkKVxyXG5cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZScgfHwgZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50Jykge1xyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ2dyb3VwJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgIGlmIChncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZ3JvdXBfcmVjYWxsJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZnJpZW5kX3JlY2FsbCcgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIHJldHVybiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdUZGMDhcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdTRFMERcdTUxNjVcdTVFOTNcdUZGMENcdTkwN0ZcdTUxNERcdTgxRUFcdTk1RUVcdTgxRUFcdTdCNTRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc1NlbGYoZXY6IE9uZWJvdEV2ZW50LCBzZWxmVWluOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuIHRydWVcclxuICBpZiAoc2VsZlVpbiA9PT0gJycpIHJldHVybiBmYWxzZVxyXG4gIHJldHVybiBTdHJpbmcoZXYudXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW4gfHwgU3RyaW5nKGV2LnNlbmRlcj8udXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1NEUzQVx1N0E3QVx1RkYwOFx1NkNBMVx1NjcwOVx1NkJCNVx1MzAwMVx1NEU1Rlx1NkNBMVx1NjcwOVx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0E3QVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc0VtcHR5KGV2OiBPbmVib3RFdmVudCk6IGJvb2xlYW4ge1xyXG4gIGNvbnN0IGhhc1JhdyA9IHR5cGVvZiBldi5yYXdfbWVzc2FnZSA9PT0gJ3N0cmluZycgJiYgZXYucmF3X21lc3NhZ2UudHJpbSgpICE9PSAnJ1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSBldi5tZXNzYWdlXHJcbiAgaWYgKEFycmF5LmlzQXJyYXkobWVzc2FnZSkpIHJldHVybiBtZXNzYWdlLmxlbmd0aCA9PT0gMCAmJiAhaGFzUmF3XHJcbiAgaWYgKHR5cGVvZiBtZXNzYWdlID09PSAnc3RyaW5nJykgcmV0dXJuIG1lc3NhZ2UudHJpbSgpID09PSAnJyAmJiAhaGFzUmF3XHJcbiAgcmV0dXJuIG1lc3NhZ2UgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlID09PSBudWxsID8gIWhhc1JhdyA6IGZhbHNlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEluZ3Jlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOG9uRXZlbnRcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbmdyZXNzKG9wdGlvbnM6IEluZ3Jlc3NPcHRpb25zKTogSW5ncmVzcyB7XHJcbiAgY29uc3QgeyBhY2Nlc3MsIGZlZWQsIGRpc3BhdGNoLCBzZWxmVWluLCBsb2cgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxIHJlcXVlc3RcdUZGMUFcdTUzRUFcdTg0M0RcdTc2RDhcdUZGMENcdTRFMERcdTg5RTZcdTUzRDFcdTRFRkJcdTRGNTVcdTgxRUFcdTUyQThcdTUyQThcdTRGNUNcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVSZXF1ZXN0KGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcclxuICAgIHJlYy50ZXh0ID0gSlNPTi5zdHJpbmdpZnkoZXYpXHJcbiAgICByZWMuc2VncyA9IFsncmVxdWVzdCddXHJcbiAgICByZWMubWlkID0gdHlwZW9mIGV2LmZsYWcgPT09ICdzdHJpbmcnICYmIGV2LmZsYWcgIT09ICcnID8gZXYuZmxhZyA6IHJlYy5taWRcclxuICAgIGZlZWQuYXBwZW5kKFtyZWNdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2IG5vdGljZVx1RkYxQVx1NTNFQVx1OEJBNFx1NjRBNFx1NTZERVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZU5vdGljZShldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgIT09ICdncm91cF9yZWNhbGwnICYmIGV2Lm5vdGljZV90eXBlICE9PSAnZnJpZW5kX3JlY2FsbCcpIHJldHVyblxyXG4gICAgY29uc3QgbWlkID0gZXYubWVzc2FnZV9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lm1lc3NhZ2VfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5tZXNzYWdlX2lkKVxyXG4gICAgaWYgKG1pZCA9PT0gJycpIHJldHVyblxyXG4gICAgZmVlZC5tYXJrUmVjYWxsZWQoY2hhdElkLCBtaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFOEJcdTRFRjZcdTRFM0JcdTZENDFcdTdBMEJcdUZGMUFcdTg5RTNcdTY3OTBcdTRGMUFcdThCREQgXHUyMTkyIFx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGUoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRPZihldilcclxuICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVyblxyXG4gICAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm5cclxuXHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgICBoYW5kbGVOb3RpY2UoZXYsIGNoYXRJZClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgICAgaGFuZGxlUmVxdWVzdChldiwgY2hhdElkKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlJyAmJiBldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm5cclxuICAgIGlmIChpc1NlbGYoZXYsIHNlbGZVaW4pIHx8IGlzRW1wdHkoZXYpKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXHJcbiAgICAvLyBcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDhcdTkxQ0RcdTU5MERcdTYyOTVcdTkwMTJcdUZGMDlcdTRFMERcdTUxOERcdTUyMDZcdTUzRDFcdUZGMENcdTkwN0ZcdTUxNERcdTRFMEJcdTZFMzhcdTYyOEFcdTU0MENcdTRFMDBcdTY3NjFcdTU5MDRcdTc0MDZcdTRFMjRcdTZCMjFcclxuICAgIGlmIChmZWVkLmFwcGVuZChbcmVjXSkgPiAwKSB7XHJcbiAgICAgIGxvZz8uZGVidWcoYCR7Y2hhdElkfSBbJHtyZWMuc3JjfV0gJHtyZWMubmlja30oJHtyZWMudWlkfSk6ICR7cmVjLnRleHR9YClcclxuICAgICAgZGlzcGF0Y2gocmVjKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgaGFuZGxlKGV2KVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1OTA0XHU3NDA2XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1ODhDNVx1OTE0RFx1RkYxQVx1NjI4QVx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTZFMzhcdTY4MDcgLyBcdTdGM0FcdTUzRTMgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMzJcdTYyMTBcdTRFMDBcdTRFMkFcdTUzNTVcdTRGOEJcbi8vXG4vLyBcdThGRDlcdTY2MkZcdTZCNjVcdTlBQTQgNyBcdTc2ODRcdTY3MDBcdTVDMEZcdTg4QzVcdTkxNERcdTVDNDJcdUZGMDhcdTVCOENcdTY1NzRcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTU3MjhcdTU0MEVcdTdFRURcdTZCNjVcdTlBQTRcdUZGMDlcdUZGMUFcbi8vICAgLSBcdThERUZcdTc1MzFcdTVDNDJcdTUzRUFcdTYyRkZcdThGRDlcdTRFMDBcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMENcdTRFMERcdTUxNzNcdTVGQzNcdTRFMEJcdTk3NjJcdTU0MDQgc3RvcmUgXHU2MDBFXHU0RTQ4XHU1RUZBXHVGRjFCXG4vLyAgIC0gZ3JhbnRSZWFkIFx1OEZENFx1NTZERSBjaGFuZ2VkOnRydWUgXHU2NUY2XHU3QUNCXHU1MjNCXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjA4XHU4RkQ5XHU0RTAwXHU2QjY1XHU1NzI4XHU4RkQ5XHU5MUNDXHU2M0E1XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU2NTM2XHU2MjEwXHU0RTAwXHU0RUZEXHU1MTg1XHU1QjU4XHU1RkVCXHU3MTY3XHVGRjBDXHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyIC9iYWNrZmlsbCBcdTVDMzFcdTgwRkRcdTc3MEJcdTUyMzBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHVGRjFCXG4vLyAgIC0gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3RURGXHU0RTAwXHU4RDcwXHU4RkQ5XHU5MUNDXHVGRjFBZmVlZCBcdTg4NEMgKyBcdTZFMzhcdTY4MDcgKyBcdTdGM0FcdTUzRTNcdTRFMDBcdThENzdcdTUyMjBcdUZGMENcdTVFNzZcdTUxOTlcdTRFMDBcdTY3NjEgYXVkaXQgXHU3NTU5XHU3NUQ1XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgeyBkYXRhRGlyIGFzIGx1bWFEYXRhRGlyIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB7IGNyZWF0ZUFjY2Vzc1N0b3JlIH0gZnJvbSAnLi4vY29yZS9zdG9yZS9hY2Nlc3MuanMnXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlLCBDaGF0UGVybXMgfSBmcm9tICcuLi9jb3JlL3N0b3JlL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgSGlzdG9yeU1zZyB9IGZyb20gJy4uL29uZWJvdC9oaXN0b3J5LmpzJ1xuaW1wb3J0IHsgY3JlYXRlQXVkaXQgfSBmcm9tICcuL2F1ZGl0LmpzJ1xuaW1wb3J0IHR5cGUgeyBBdWRpdFN0b3JlIH0gZnJvbSAnLi9hdWRpdC5qcydcbmltcG9ydCB7IGNyZWF0ZUJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB0eXBlIHsgQmFja2ZpbGxQcm9ncmVzcywgQmFja2ZpbGxSZWFzb24sIEJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB7IG9wZW5DdXJzb3JzLCBvcGVuR2FwcyB9IGZyb20gJy4vY3Vyc29ycy5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHsgb3BlbkZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgeyBjcmVhdGVJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1ODk4MVx1NzcwQlx1NzY4NFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFZpZXcge1xuICAvKiogXHU2QjYzXHU1NzI4XHU1NkRFXHU4ODY1XHU3Njg0XHU0RjFBXHU4QkREXHU0RTBFXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdUZGMDhcdTU0MkJcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdUZGMDlcdTMwMDIgKi9cbiAgcGVuZGluZzogbnVtYmVyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdUZGMUJcdTRFMDBcdTZCMjFcdTkwRkRcdTZDQTFcdThERDFcdThGQzdcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsXG59XG5cbi8qKiBcdTY1MzlcdTY3NDNcdTk2NTBcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTc2RjRcdTYzQTVcdTdFRDlcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTVGNTNcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzQ2hhbmdlIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU4QkZCXHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIHJlYWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xuICB3cml0ZTogYm9vbGVhblxuICAvKiogXHU2NzJDXHU2QjIxXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU2NTM5XHU0RTg2XHU2NzQzXHU5NjUwXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTNBIGZhbHNlXHVGRjA5XHUzMDAyICovXG4gIGNoYW5nZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTZFMFx1NkI2NFx1NTQyRlx1NTJBOFx1NEU4Nlx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBiYWNrZmlsbFN0YXJ0ZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOFx1NTQyQlx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOVx1MzAwMiAqL1xuICBwZXJtczogQ2hhdFBlcm1zXG59XG5cbi8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVtb3ZlUmVzdWx0IHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZWQ6IG51bWJlclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIGN1cnNvcnM6IGJvb2xlYW5cbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICBnYXBzOiBudW1iZXJcbn1cblxuLyoqIFx1NTIxQlx1NUVGQVx1OEZEMFx1ODg0Q1x1NjVGNlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cbiAgZGF0YURpcj86IHN0cmluZ1xuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRCBhY2Nlc3MuanNvblx1MzAwMlxuICAgKiAgXHU0RjIwXHU1MUZEXHU2NTcwXHU2NUY2XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xuICBzZWxmVWluOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTU5N0RcdTU0MEVcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjVcdUZGMENcdTRFMERcdTRGMjBcdTY1RjZcdTU2REVcdTg4NjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDIgKi9cbiAgZmV0Y2g/OiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0cz86IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIHBhZ2VTaXplPzogbnVtYmVyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cbiAgcmVxdWVzdEludGVydmFsTXM/OiBudW1iZXJcbiAgLyoqIFx1N0I0OVx1NUY4NVx1NUI5RVx1NzNCMFx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1MzAwQ1x1NTNFQVx1NjNBOFx1OEZEQlx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwRFx1NzY4NFx1NzI0OFx1NjcyQ1x1MzAwMiAqL1xuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTg0M0RcdTc2RDhcdTU0MEVcdTc2ODRcdTUyMDZcdTUzRDFcdTUxRkFcdTUzRTNcdUZGMDhTaWduYWwgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTc2ODRcdTYzMDJcdTcwQjlcdUZGMDlcdUZGMUJcdTlFRDhcdThCQTRcdTRFQzBcdTRFNDhcdTkwRkRcdTRFMERcdTUwNUFcdTMwMDIgKi9cbiAgZGlzcGF0Y2g/OiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXG59XG5cbi8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdUZGMUFcdThERUZcdTc1MzFcdTRFMEVcdTk3NjJcdTY3N0ZcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWUge1xuICAvKiogXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHUzMDAyICovXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NUI1OFx1NTBBOFx1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHUzMDAyICovXG4gIGF1ZGl0OiBBdWRpdFN0b3JlXG4gIC8qKiBcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTMwMDIgKi9cbiAgYmFja2ZpbGw6IEJhY2tmaWxsV29ya2VyXG4gIC8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTRFMEFcdTU0MEVcdTc1MzFcdTVCODNcdTU1ODJcdTRFOEJcdTRFRjZcdUZGMDlcdTMwMDIgKi9cbiAgaW5ncmVzczogSW5ncmVzc1xuICAvKiogXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBICsgXHU1REYyXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHVGRjA5XHVGRjBDXHU4ODY1XHU0RTBBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdUZGMUJcdTUzRUZcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdUZGMENcdTVFNDJcdTdCNDlcdTk3NjAgZmVlZCBcdTRFMEVcdTZFMzhcdTY4MDdcdTMwMDIgKi9cbiAgc3RhcnQoKTogdm9pZFxuICAvKiogXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGXHU1NDBFXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHVGRjA4ZnJvbVx1MjE5MnRvIFx1N0E5N1x1NTNFM1x1NkNBMVx1NTcyOFx1NjUzNlx1RkYwOVx1RkYxQVx1N0VEOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHUzMDAyICovXG4gIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWRcbiAgLyoqIFx1NjUzOVx1OEJGQiAvIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQlx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1NEUxNFx1NzcxRlx1NzY4NFx1NTNEOFx1NjZGNFx1NjVGNlx1ODFFQVx1NTJBOFx1NjM5Mlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZVxuICAvKiogXHU1M0Q2XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHVGRjA4XHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyXHVGRjA5XHUzMDAyICovXG4gIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3XG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTZEODhcdTYwNkZcdTMwMDFcdTZFMzhcdTY4MDdcdTMwMDFcdTdGM0FcdTUzRTNcdTVFNzZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhPzogc3RyaW5nKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+XG4gIC8qKiBcdTdCNDlcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTVGM0FcdTUyMzYgZmx1c2ggXHU1RTc2XHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU2MzAyXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEUwQVx1OTY1MFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYxQVx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OCAvIFx1NUYwMFx1NjczQVx1ODg2NVx1OUY1MCAvIFx1OTFDRFx1OEZERVx1ODg2NVx1OUY1MFx1MzAwMiAqL1xuY29uc3QgREVGQVVMVF9MSU1JVFM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPiA9IHsgZ3JhbnQ6IDUwMCwgcmVzdGFydDogMjAwLCByZWNvbm5lY3Q6IDUwIH1cblxuLyoqXG4gKiBcdTY3ODRcdTkwMjBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdTYyNDBcdTY3MDkgc3RvcmUgXHU1MTcxXHU3NTI4XHU0RTAwXHU0RTJBXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFXHU2NUY2XHU5NDlGXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRmVlZFJ1bnRpbWVPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUZlZWRSdW50aW1lKG9wdGlvbnM6IEZlZWRSdW50aW1lT3B0aW9ucyk6IEZlZWRSdW50aW1lIHtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcbiAgY29uc3QgZGlyID0gb3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKClcblxuICBjb25zdCBhY2Nlc3MgPSBjcmVhdGVBY2Nlc3NTdG9yZSh7IGRhdGFEaXI6IGRpciwgb3duZXJVaW46IG9wdGlvbnMub3duZXJVaW4sIG5vdywgbG9nIH0pXG4gIGNvbnN0IGZlZWQgPSBvcGVuRmVlZCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcbiAgY29uc3QgY3Vyc29ycyA9IG9wZW5DdXJzb3JzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgZ2FwcyA9IG9wZW5HYXBzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgYXVkaXQgPSBjcmVhdGVBdWRpdCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcblxuICAvKiogXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHU0RjFBXHU4QkREXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgbGV0IGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1MzAwMiAqL1xuICBsZXQgcGVuZGluZyA9IDBcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1MzAwMiAqL1xuICBsZXQgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcblxuICBjb25zdCBiYWNrZmlsbCA9IGNyZWF0ZUJhY2tmaWxsV29ya2VyKHtcbiAgICBmZWVkLFxuICAgIGN1cnNvcnMsXG4gICAgZ2FwcyxcbiAgICBmZXRjaDpcbiAgICAgIG9wdGlvbnMuZmV0Y2ggPz9cbiAgICAgIChhc3luYyAoKSA9PiB7XG4gICAgICAgIHRocm93IG5ldyBFcnJvcignT25lQm90IFx1N0Y1MVx1NTE3M1x1OEZEOFx1NkNBMVx1NjNBNVx1NTE2NVx1RkYwQ1x1NTZERVx1ODg2NVx1NjY4Mlx1NEUwRFx1NTNFRlx1NzUyOCcpXG4gICAgICB9KSxcbiAgICBsaW1pdHM6IG9wdGlvbnMubGltaXRzID8/IERFRkFVTFRfTElNSVRTLFxuICAgIHBhZ2VTaXplOiBvcHRpb25zLnBhZ2VTaXplLFxuICAgIHJlcXVlc3RJbnRlcnZhbE1zOiBvcHRpb25zLnJlcXVlc3RJbnRlcnZhbE1zLFxuICAgIHNsZWVwOiBvcHRpb25zLnNsZWVwLFxuICAgIG5vdyxcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXG4gICAgbG9nLFxuICB9KVxuXG4gIGJhY2tmaWxsLm9uUHJvZ3Jlc3MoKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCA9PiB7XG4gICAgY3VycmVudCA9IHsgY2hhdElkOiBwcm9ncmVzcy5jaGF0SWQsIGRvbmU6IHByb2dyZXNzLmRvbmUsIHRvdGFsOiBwcm9ncmVzcy50b3RhbCB9XG4gIH0pXG4gIGJhY2tmaWxsLm9uRG9uZSgoZG9uZSk6IHZvaWQgPT4ge1xuICAgIHBlbmRpbmcgPSBNYXRoLm1heCgwLCBwZW5kaW5nIC0gMSlcbiAgICBpZiAoY3VycmVudD8uY2hhdElkID09PSBkb25lLmNoYXRJZCkgY3VycmVudCA9IG51bGxcbiAgICBsYXN0ID0geyBjaGF0SWQ6IGRvbmUuY2hhdElkLCBhdDogbm93KCkgfVxuICB9KVxuXG4gIGNvbnN0IGluZ3Jlc3MgPSBjcmVhdGVJbmdyZXNzKHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBkaXNwYXRjaDogb3B0aW9ucy5kaXNwYXRjaCA/PyAoKCkgPT4ge30pLFxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcbiAgICBsb2csXG4gIH0pXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1OEJCMFx1OEQyNlx1N0I0OVx1NUI4M1x1N0VEM1x1Njc1Rlx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcGFyYW0gcmVhc29uIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVucXVldWVCYWNrZmlsbChjaGF0SWQ6IHN0cmluZywgcmVhc29uOiBCYWNrZmlsbFJlYXNvbik6IHZvaWQge1xuICAgIHBlbmRpbmcgKz0gMVxuICAgIGJhY2tmaWxsLmVucXVldWUoeyBjaGF0SWQsIHJlYXNvbiB9KVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTNENlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1RkYxQlx1NkNBMVx1NjcwOVx1OEJCMFx1NUY1NVx1NjVGNlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQyArIFx1NUY1M1x1NEUwQlx1NUYwMFx1NTE3M1x1NjJGQ1x1NEUwMFx1NjgzQ1x1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcm1zT2YoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xuICAgIGNvbnN0IGZvdW5kID0gYWNjZXNzLmxpc3QoKS5maW5kKChpdGVtKSA9PiBpdGVtLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgIGlmIChmb3VuZCkge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcmVhZDogZm91bmQucmVhZCxcbiAgICAgICAgd3JpdGU6IGZvdW5kLndyaXRlLFxuICAgICAgICByZWFkR3JhbnRlZEF0OiBmb3VuZC5yZWFkR3JhbnRlZEF0LFxuICAgICAgICB3cml0ZUdyYW50ZWRBdDogZm91bmQud3JpdGVHcmFudGVkQXQsXG4gICAgICAgIHJldm9rZWRSZWFkQXQ6IGZvdW5kLnJldm9rZWRSZWFkQXQsXG4gICAgICAgIHJldm9rZWRXcml0ZUF0OiBmb3VuZC5yZXZva2VkV3JpdGVBdCxcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIHJlYWQ6IGFjY2Vzcy5jYW5SZWFkKGNoYXRJZCksXG4gICAgICB3cml0ZTogYWNjZXNzLmNhbldyaXRlKGNoYXRJZCksXG4gICAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxuICAgICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXG4gICAgICByZXZva2VkUmVhZEF0OiBudWxsLFxuICAgICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgYXVkaXQsXG4gICAgYmFja2ZpbGwsXG4gICAgaW5ncmVzcyxcblxuICAgIHN0YXJ0KCk6IHZvaWQge1xuICAgICAgLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU0RTBEXHU1NzI4IGFjY2Vzcy5saXN0KCkgXHU5MUNDXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjBDXHU4OTgxXHU1MzU1XHU3MkVDXHU1MkEwXHU4RkRCXHU2NzY1XG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZXN0YXJ0JylcbiAgICAgIGlmIChjaGF0cy5zaXplID4gMCkgbG9nPy5pbmZvKGBcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOWApXG4gICAgfSxcblxuICAgIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWQge1xuICAgICAgLy8gXHU1M0VBXHU2NzA5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU2MjREXHU1M0VGXHU4MEZEXHU0RTIyXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHVGRjBDXHU3RjNBXHU1M0UzXHU0RTVGXHU1QzMxXHU1M0VBXHU0RTNBXHU1QjgzXHU0RUVDXHU4QkIwXG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxuICAgICAgaWYgKGNoYXRzLnNpemUgPT09IDApIHJldHVyblxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIHtcbiAgICAgICAgLy8gXHU1MTQ4XHU4QkIwXHU3RjNBXHU1M0UzXHU1MThEXHU2MzkyXHU1NkRFXHU4ODY1XHVGRjFBXHU1NkRFXHU4ODY1XHU4ODY1XHU1Rjk3XHU0RTBBXHU3Njg0XHU5MEU4XHU1MjA2XHU0RjFBXHU4OEFCXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU2MzIxXHU0RjRGXHU5MUNEXHU1OTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU4ODY1XHU0RTBEXHU0RTBBXHU3Njg0XHU3NTU5XHU3NzQwXHU3RjNBXHU1M0UzXHU1M0VGXHU4OUUzXHU5MUNBXG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkLCBhdDogdG8sIHJlYXNvbjogJ1x1OEZERVx1NjNBNVx1NEUyRFx1NjVBRCcsIGZyb21BdDogZnJvbSwgdG9BdDogdG8sIGJmOiAncmVjb25uZWN0JyB9KVxuICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVjb25uZWN0JylcbiAgICAgIH1cbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KGBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKCh0byAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1NTQwRVx1NjA2Mlx1NTkwRFx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyXHU5MUNEXHU4RkRFXHU1NkRFXHU4ODY1YCksXG4gICAgICApXG4gICAgfSxcblxuICAgIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlIHtcbiAgICAgIGxldCBjaGFuZ2VkID0gZmFsc2VcbiAgICAgIGxldCBiYWNrZmlsbFN0YXJ0ZWQgPSBmYWxzZVxuICAgICAgaWYgKHBhdGNoLnJlYWQgPT09IHRydWUpIHtcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYWNjZXNzLmdyYW50UmVhZChjaGF0SWQpXG4gICAgICAgIGNoYW5nZWQgPSBjaGFuZ2VkIHx8IHJlc3VsdC5jaGFuZ2VkXG4gICAgICAgIGlmIChyZXN1bHQuY2hhbmdlZCkge1xuICAgICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdncmFudCcpXG4gICAgICAgICAgYmFja2ZpbGxTdGFydGVkID0gdHJ1ZVxuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKHBhdGNoLnJlYWQgPT09IGZhbHNlKSB7XG4gICAgICAgIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlUmVhZChjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuICAgICAgfVxuICAgICAgaWYgKHBhdGNoLndyaXRlID09PSB0cnVlKSBjaGFuZ2VkID0gYWNjZXNzLmdyYW50V3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcbiAgICAgIGVsc2UgaWYgKHBhdGNoLndyaXRlID09PSBmYWxzZSkgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuXG4gICAgICBjb25zdCBwZXJtcyA9IHBlcm1zT2YoY2hhdElkKVxuICAgICAgLy8gXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NjYyRlx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEY0Nlx1NEVDRFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTVDMDZcdTY3NjVcdTY1RTVcdTVGRDdcdTkxQ0NcdTZERjdcdThGREJcdTUyMkJcdTc2ODRcdTVCNTdcdTZCQjVcbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KFxuICAgICAgICAgIGBcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgJHtjaGF0SWR9XHVGRjFBXHU4QkZCPSR7cGVybXMucmVhZCA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9IFx1NTE5OT0ke3Blcm1zLndyaXRlID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30ke2NoYW5nZWQgPyAnXHVGRjA4XHU1REYyXHU1M0Q4XHU2NkY0XHVGRjA5JyA6ICdcdUZGMDhcdTY1RTBcdTUzRDhcdTUzMTZcdUZGMDknfWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlYWQ6IHBlcm1zLnJlYWQsIHdyaXRlOiBwZXJtcy53cml0ZSwgY2hhbmdlZCwgYmFja2ZpbGxTdGFydGVkLCBwZXJtcyB9XG4gICAgfSxcblxuICAgIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3IHtcbiAgICAgIHJldHVybiB7IGN1cnJlbnQsIHBlbmRpbmcsIGxhc3QgfVxuICAgIH0sXG5cbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWEgPSAnYXBpJyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PiB7XG4gICAgICBjb25zdCByZW1vdmVkID0gYXdhaXQgZmVlZC5yZW1vdmVDaGF0KGNoYXRJZClcbiAgICAgIGNvbnN0IGN1cnNvcnNSZW1vdmVkID0gY3Vyc29ycy5yZW1vdmUoY2hhdElkKVxuICAgICAgY29uc3QgZ2Fwc1JlbW92ZWQgPSBnYXBzLmNsZWFyKGNoYXRJZClcbiAgICAgIGF1ZGl0LnJlY29yZCh7IGFjdGlvbjogJ2ZlZWQucmVtb3ZlJywgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQsIHZpYSB9KVxuICAgICAgbG9nPy5pbmZvKFxuICAgICAgICByZWRhY3QoXG4gICAgICAgICAgYFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RSAke2NoYXRJZH1cdUZGMUFcdTZEODhcdTYwNkYgJHtyZW1vdmVkfSBcdTY3NjFcdUZGMENcdTZFMzhcdTY4MDcgJHtjdXJzb3JzUmVtb3ZlZCA/ICdcdTVERjJcdTUyMjAnIDogJ1x1NjVFMCd9XHVGRjBDXHU3RjNBXHU1M0UzICR7Z2Fwc1JlbW92ZWR9IFx1Njc2MWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCB9XG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBiYWNrZmlsbC5pZGxlKClcbiAgICB9LFxuXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBmZWVkLmNsb3NlKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcclxuLy8gICAtIG9uZWJvdC9nYXRld2F5LnRzXHVGRjFBT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NkI2M1x1NTQxMSBXUyArIFx1NjVBRFx1N0VCRlx1OTFDRFx1OEZERVx1RkYwOVxyXG4vLyAgIC0gc3RvcmUvcnVudGltZS50c1x1RkYxQVx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYwOFx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcclxuLy8gICAtIHBlcmNlcHRpb24vXHVGRjFBU2lnbmFsIFx1NzUxRlx1NjIxMFx1RkYwOGZlZWQgXHUyMTkyIFx1NEZFMVx1NTNGN1x1RkYwOVxyXG4vLyAgIC0gZGVsaXZlcnkvXHVGRjFBXHU1NTJGXHU0RTAwXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHVGRjA4UG9saWN5IC8gXHU2MDNCXHU1RjAwXHU1MTczIC8gXHU4MEZEXHU1MjlCIC8gXHU5NjUwXHU5ODkxIC8gXHU1QkExXHU4QkExXHVGRjA5XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1NEYxQVx1OEJERCAvIFx1OEJBMlx1OTYwNSAvIFx1NEVGQlx1NTJBMSAvIFx1NUJBMVx1NjI3OVx1NTZERVx1OERFRlx1RkYwOFx1ODlDMSBtYXJrZG93bi9cdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDgubWQgXHU3QjJDIDMgXHU2QjY1XHU4RDc3XHVGRjA5XHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1OEZEOVx1NEUyQVx1NjU4N1x1NEVGNlx1NjYyRiBUeXBlU2NyaXB0IFx1NkU5MFx1NzgwMVx1RkYwQ0RTSCBcdTVCOUVcdTk2NDVcdTUyQTBcdThGN0RcdTc2ODRcdTY2MkYgc2NyaXB0cy9idWlsZC1ob3N0Lm1qcyBcdTYyNTNcdTUxRkFcdTY3NjVcdTc2ODQgZGlzdC9ob3N0LmpzXHUzMDAyXHJcbi8vIFx1NjUzOVx1NUI4Q1x1NUZDNVx1OTg3QiBgbnBtIHJ1biBidWlsZDpob3N0YCBcdTVFNzZcdTkxQ0RcdTU0MkYgRFNIXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVMb2dnZXIgfSBmcm9tICcuL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVDb250cm9sIH0gZnJvbSAnLi9ob3N0L2NvbnRyb2wuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcclxuaW1wb3J0IHsgY3JlYXRlRXZlbnRDbGllbnQgfSBmcm9tICcuL29uZWJvdC9nYXRld2F5LmpzJ1xyXG5pbXBvcnQgeyBmZXRjaEZyaWVuZEhpc3RvcnksIGZldGNoR3JvdXBIaXN0b3J5IH0gZnJvbSAnLi9vbmVib3QvaGlzdG9yeS5qcydcclxuaW1wb3J0IHsgY3JlYXRlRmVlZFJ1bnRpbWUgfSBmcm9tICcuL3N0b3JlL3J1bnRpbWUuanMnXHJcbmltcG9ydCB0eXBlIHsgSG9zdENvbnRleHQgfSBmcm9tICcuL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTU0MERcdUZGMUFcdTRFMEUgY29yZGlzLnBhdGNoLnltbCBcdTkxQ0NcdTc2ODQgaWQgXHU0RTAwXHU4MUY0XHVGRjBDXHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU5MUNDXHU5MEZEXHU2MzA5XHU4RkQ5XHU0RTJBXHU1NDBEXHU1QjU3XHU2MjdFXHU1QjgzXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBuYW1lID0gJ2x1bWEnXHJcblxyXG4vKiogXHU5NzAwXHU4OTgxXHU3Njg0XHU1QkJGXHU0RTNCXHU2NzBEXHU1MkExXHVGRjFBXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4IHdlYlNlcnZlclx1RkYxQlx1NkNBMVx1NjcwOVx1NUI4M1x1NUMzMVx1NTNFQVx1OEREMVx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IGluamVjdCA9IFsnd2ViU2VydmVyJ11cclxuXHJcbi8qKiBcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTdGNTFcdTk4NzVcdTUzNEFcdThGQjlcdTUxOTlcdTZCN0JcdTU0MENcdTRFMDBcdTRFMkFcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUFJFRklYID0gJy9sdW1hL2FwaSdcclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTYzMDJcdThGN0RcdTUxNjVcdTUzRTNcdUZGMENcdTc1MzEgRFNIIFx1NTcyOFx1NkZDMFx1NkQzQlx1OEJFNVx1NjNEMlx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gY3R4IERTSCBcdTVCQkZcdTRFM0JcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMDhcdTc1MjhcdTUyMzBcdTc2ODRcdTY3MERcdTUyQTFcdTg5QzEgc3JjL3R5cGVzL2hvc3QtY29udGV4dC50c1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5KGN0eDogSG9zdENvbnRleHQpOiB2b2lkIHtcclxuICBjb25zdCBsb2dnZXIgPSBjcmVhdGVMb2dnZXIoeyBkc2g6IGN0eCB9KVxyXG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXHJcbiAgY29uc3QgY29udHJvbCA9IGNyZWF0ZUNvbnRyb2wobG9nZ2VyLCB7XHJcbiAgICAvLyBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUFydW50aW1lIFx1NTcyOCBjb250cm9sIFx1NEU0Qlx1NTQwRVx1NTIxQlx1NUVGQVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NzUyOFx1NjBGMFx1NjAyN1x1NTNENlx1NTAzQ1x1NjNBNVx1NEUwQVx1RkYwOFx1NEUwRSBlbmRwb2ludCBcdTU0MENcdTZCM0VcdTZBMjFcdTVGMEZcdUZGMDlcclxuICAgIGFjY2VzczogKCkgPT4gcnVudGltZT8uYWNjZXNzLFxyXG4gIH0pXHJcbiAgLy8gXHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1XHU3Njg0XHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1M0Q2XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU1RkVCXHU3MTY3XHVGRjA4XHU2NTM5XHU1M0Y3XHU1NDBFXHU5NzYwXHU5MUNEXHU1NDJGXHU4RERGXHU5NjhGXHVGRjA5XHVGRjBDXHJcbiAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU2Mjk1XHU5MDEyXHU1MjI0XHU1QjlBXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA5XHUzMDAyXHJcbiAgY29uc3Qgc2V0dGluZ3MgPSBjb250cm9sLmNvbmZpZygpLmNvbmZpZ1xyXG4gIGNvbnN0IHJ1bnRpbWUgPSBjcmVhdGVGZWVkUnVudGltZSh7XHJcbiAgICAvLyBcdTRFM0JcdTRFQkFcdTUzRjdcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTY3NDNcdTk2NTBcdTc3RURcdThERUZcdTRFMEVcdTU2REVcdTg4NjVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMDhcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVxyXG4gICAgb3duZXJVaW46ICgpID0+IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnLnVzZXJRUSxcclxuICAgIHNlbGZVaW46IHNldHRpbmdzLmJvdFFRLFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3N0b3JlJyksXHJcbiAgICAvLyBcdTU2REVcdTg4NjVcdTk3NjBcdTVCODNcdTYyQzlcdTdGNTFcdTUxNzNcdTUzODZcdTUzRjJcdUZGMUJcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTkxNERcdTdGNkVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcclxuICAgIGZldGNoOiBhc3luYyAoY2hhdElkLCBwYWdlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGVuZHBvaW50ID0gY29udHJvbC5lbmRwb2ludCgpXHJcbiAgICAgIGlmIChjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykpIHtcclxuICAgICAgICByZXR1cm4gZmV0Y2hHcm91cEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgnZ3JvdXA6Jy5sZW5ndGgpLCB7IHNlcTogcGFnZS5zZXEsIGNvdW50OiBwYWdlLmNvdW50IH0pXHJcbiAgICAgIH1cclxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdwcml2YXRlOicpKSB7XHJcbiAgICAgICAgcmV0dXJuIGZldGNoRnJpZW5kSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdwcml2YXRlOicubGVuZ3RoKSwge1xyXG4gICAgICAgICAgc2VxOiBwYWdlLnNlcSxcclxuICAgICAgICAgIGNvdW50OiBwYWdlLmNvdW50LFxyXG4gICAgICAgIH0pXHJcbiAgICAgIH1cclxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtjaGF0SWR9YClcclxuICAgIH0sXHJcbiAgfSlcclxuXHJcbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxyXG4gIGlmICghd2ViU2VydmVyKSB7XHJcbiAgICBsb2cud2FybignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5IHdlYlNlcnZlciBcdTY3MERcdTUyQTFcdUZGMENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTRFMERcdTZDRThcdTUxOENcdUZGMDhcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU3MTY3XHU1RTM4XHVGRjA5JylcclxuICB9IGVsc2Uge1xyXG4gICAgcmVnaXN0ZXJSb3V0ZXMoe1xyXG4gICAgICB3ZWJTZXJ2ZXIsXHJcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcclxuICAgICAgcHJlZml4OiBQUkVGSVgsXHJcbiAgICAgIGNvbnRyb2wsXHJcbiAgICAgIHJ1bnRpbWUsXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgLy8gT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OFx1N0IyQyAwIFx1NkI2NVx1RkYwOVx1RkYxQVx1OEZERSBTbm93THVtYSBcdTc2ODRcdTZCNjNcdTU0MTEgV1MgXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgLy8gXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU1QzFEXHU4QkQ1XHU5MEZEXHU3M0IwXHU4QkZCXHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2IFNub3dMdW1hIFx1NzZFRVx1NUY1NSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1MzAwMlxyXG4gIGNvbnN0IGxpdmUgPSBjcmVhdGVFdmVudENsaWVudCh7XHJcbiAgICBlbmRwb2ludDogKCkgPT4gY29udHJvbC5lbmRwb2ludCgpLFxyXG4gICAgZXhwZWN0VWluOiBzZXR0aW5ncy5ib3RRUSxcclxuICAgIG9uRXZlbnQ6IChldikgPT4ge1xyXG4gICAgICAvLyBsb2cuZGVidWcoYHJhdyBldmVudDogJHtldi5wb3N0X3R5cGV9ICR7SlNPTi5zdHJpbmdpZnkoZXYpLnNsaWNlKDAsIDMwMCl9YClcclxuICAgICAgcnVudGltZS5pbmdyZXNzLm9uRXZlbnQoZXYpXHJcbiAgICB9LFxyXG4gICAgLy8gXHU4RkRFXHU2M0E1XHU1QzMxXHU3RUVBICsgXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHVGRjA4c2VsZl9pZCBcdTRFMERcdTdCMjZcdTc2ODRcdTRGMUFcdTg4QUJcdTRFMjJcdTVGMDNcdTVFNzZcdTY1QURcdTVGMDBcdUZGMDlcdTIxOTIgXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjFCXHJcbiAgICAvLyBcdTRFMEFcdTk3NjIgU25vd0x1bWEgXHU1NDJGXHU1MkE4XHU1NDBFXHU5MEEzXHU2NzYxXHU0RUNEXHU3MTM2XHU0RkREXHU3NTU5XHVGRjFBXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1OTc2MFx1NUI4M1x1NTE1Q1x1NUU5NVxyXG4gICAgb25SZWFkeTogKCkgPT4gcnVudGltZS5zdGFydCgpLFxyXG4gICAgb25SZWNvbm5lY3Q6ICh7IGZyb20sIHRvIH0pID0+IHJ1bnRpbWUubm90ZURpc2Nvbm5lY3QoZnJvbSwgdG8pLFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ2dhdGV3YXknKSxcclxuICB9KVxyXG5cclxuICBjdHguZWZmZWN0KFxyXG4gICAgKCkgPT4gKCkgPT4ge1xyXG4gICAgICAvLyBcdTUzNzhcdThGN0RcdTUzNzMgZmx1c2hcdUZGMENcdTRFMERcdTYzMDIgcHJvY2Vzcy5vbignZXhpdCcpXHJcbiAgICAgIHZvaWQgcnVudGltZS5jbG9zZSgpXHJcbiAgICB9LFxyXG4gICAgJ2x1bWE6IFx1NjExRlx1NzdFNVx1NUM0Mlx1NUI1OFx1NTBBOCcsXHJcbiAgKVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcdThENzdcdTY3NjVcdTRFNEJcdTU0MEVcdTUxOERcdTg4NjVcdTRFMDBcdTZCMjFcdTUzODZcdTUzRjJcdUZGMUFcclxuICAgIC8vIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdThGRDhcdTU3MjhcdTdGNTFcdTUxNzNcdTkxQ0NcdUZGMENcdTU5MkFcdTY1RTlcdTYyQzlcdTRGMUFcdThGREVcdTRFMERcdTRFMEFcdTMwMDJcclxuICAgIC8vIFx1NTNFQVx1NTE1Q1x1NUU5NVx1MzAwQ1x1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTMwMERcdTc2ODRcdTU3M0FcdTY2NkZcdUZGMDhcdTkwQTNcdTY1RjYgb25SZWFkeSBcdTZDMzhcdThGRENcdTRFMERcdTRGMUFcdTY3NjVcdUZGMDlcdUZGMUJcdTkxNERcdTRFODYgV1MgXHU1QzMxXHU3QjQ5XHJcbiAgICAvLyBcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1N0VERFx1NEUwRFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHJcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHtcclxuICAgICAgaWYgKGNvbnRyb2wuZW5kcG9pbnQoKS53c1VybCA9PT0gJycpIHJ1bnRpbWUuc3RhcnQoKVxyXG4gICAgfSlcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXHJcbiAgICBsaXZlLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NScpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsUUFBUSxVQUFVLGtCQUFrQjtBQUMxRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcsTUFBTTtBQUN2RDtBQU9PLFNBQVMsV0FBVyxPQUF5QjtBQUNsRCxRQUFNLE9BQU8sUUFBUSxJQUFJLGlCQUFpQixLQUFLLFFBQVEsR0FBRyxnQkFBZ0IsTUFBTTtBQUNoRixTQUFPLEtBQUssTUFBTSxHQUFHLEtBQUs7QUFDNUI7QUFNTyxTQUFTLGFBQXFCO0FBQ25DLFNBQU8sUUFBUSxhQUFhO0FBQzlCO0FBT08sU0FBUyxVQUFVLE1BQXNCO0FBQzlDLFlBQVUsTUFBTSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ25DLFNBQU87QUFDVDtBQVFPLFNBQVMsU0FBWSxNQUFjLFVBQWdCO0FBQ3hELE1BQUk7QUFDRixRQUFJLE9BQU8sYUFBYSxNQUFNLE1BQU07QUFDcEMsUUFBSSxLQUFLLFdBQVcsQ0FBQyxNQUFNLE1BQVEsUUFBTyxLQUFLLE1BQU0sQ0FBQztBQUN0RCxXQUFPLEtBQUssTUFBTSxJQUFJO0FBQUEsRUFDeEIsUUFBUTtBQUNOLFdBQU87QUFBQSxFQUNUO0FBQ0Y7QUFRTyxTQUFTLFVBQVUsTUFBYyxPQUFzQjtBQUM1RCxZQUFVLFFBQVEsSUFBSSxDQUFDO0FBQ3ZCLFFBQU0sTUFBTSxHQUFHLElBQUksUUFBUSxRQUFRLEdBQUc7QUFDdEMsZ0JBQWMsS0FBSyxLQUFLLFVBQVUsT0FBTyxNQUFNLENBQUMsR0FBRyxNQUFNO0FBQ3pELGFBQVcsS0FBSyxJQUFJO0FBQ3RCOzs7QUN2RUEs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SztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsTUFDQTtBQUFBLElBQ0YsQ0FBQztBQUFBLEVBQ0g7QUFJQSxRQUFNLE9BQU8sa0JBQWtCO0FBQUEsSUFDN0IsVUFBVSxNQUFNLFFBQVEsU0FBUztBQUFBLElBQ2pDLFdBQVcsU0FBUztBQUFBLElBQ3BCLFNBQVMsQ0FBQyxPQUFPO0FBRWYsY0FBUSxRQUFRLFFBQVEsRUFBRTtBQUFBLElBQzVCO0FBQUE7QUFBQTtBQUFBLElBR0EsU0FBUyxNQUFNLFFBQVEsTUFBTTtBQUFBLElBQzdCLGFBQWEsQ0FBQyxFQUFFLE1BQU0sR0FBRyxNQUFNLFFBQVEsZUFBZSxNQUFNLEVBQUU7QUFBQSxJQUM5RCxLQUFLLE9BQU8sTUFBTSxTQUFTO0FBQUEsRUFDN0IsQ0FBQztBQUVELE1BQUk7QUFBQSxJQUNGLE1BQU0sTUFBTTtBQUVWLFdBQUssUUFBUSxNQUFNO0FBQUEsSUFDckI7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUVBLE1BQUksT0FBTyxNQUFNO0FBS2YsU0FBSyxRQUFRLE1BQU0sRUFBRSxLQUFLLE1BQU07QUFDOUIsVUFBSSxRQUFRLFNBQVMsRUFBRSxVQUFVLEdBQUksU0FBUSxNQUFNO0FBQUEsSUFDckQsQ0FBQztBQUNELFdBQU8sTUFBTTtBQUNYLGNBQVEsS0FBSztBQUFBLElBQ2Y7QUFBQSxFQUNGLEdBQUcsNkJBQW1CO0FBRXRCLE1BQUksT0FBTyxNQUFNO0FBRWYsU0FBSyxNQUFNO0FBQ1gsV0FBTyxNQUFNO0FBQ1gsV0FBSyxLQUFLLEtBQUs7QUFBQSxJQUNqQjtBQUFBLEVBQ0YsR0FBRyx1Q0FBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInNwYXduIiwgInJtU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJta2RpclN5bmMiLCAiam9pbiIsICJqb2luIiwgImpvaW4iLCAiam9pbiIsICJta2RpclN5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAibmFtZSIsICJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiaG9zdE9mIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJqb2luIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJ1bmxpbmtTeW5jIiwgInNwYXduIiwgInJtU3luYyIsICJuYW1lIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImpvaW4iLCAibWtkaXJTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgInJlYWRGaWxlU3luYyIsICJzbGVlcCIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAibnVtYmVyT3JOdWxsIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJta2RpclN5bmMiLCAicmVhZEZpbGVTeW5jIiwgInJlYWRkaXJTeW5jIiwgInJlbmFtZVN5bmMiLCAic3RhdFN5bmMiLCAidW5saW5rU3luYyIsICJ3cml0ZUZpbGVTeW5jIiwgImpvaW4iLCAibmFtZSJdCn0K
