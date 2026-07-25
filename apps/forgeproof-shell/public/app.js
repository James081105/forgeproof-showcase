const runtimeConfig = isRecord(globalThis.__FORGEPROOF_RUNTIME__) &&
  globalThis.__FORGEPROOF_RUNTIME__.schemaVersion === "forgeproof.runtime-config.v1"
  ? globalThis.__FORGEPROOF_RUNTIME__
  : {};
const MODE = ["OFFLINE_FIXTURE", "RECORDED_ACTUAL_RUN"].includes(runtimeConfig.sourceMode)
  ? runtimeConfig.sourceMode
  : "OFFLINE_FIXTURE";
const EVIDENCE_CLASSIFICATION = ["OFFLINE_FIXTURE", "RECORDED_ACTUAL_RUN", "TEST_FIXTURE"]
  .includes(runtimeConfig.evidenceClassification)
  ? runtimeConfig.evidenceClassification
  : "OFFLINE_FIXTURE";
const IS_FIXTURE = MODE === "OFFLINE_FIXTURE";
const IS_RECORDED = MODE === "RECORDED_ACTUAL_RUN";
const RECORDED_EVIDENCE_AVAILABLE = runtimeConfig.recordedEvidenceAvailable === true;
const FIXED_RUN_ID = "run_fixture_01";
const DEFAULT_SLUG = "fixture-proof-shell";
const REQUEST_TIMEOUT_MS = 5000;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const PUBLIC_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const STATES = [
  "PREFLIGHT", "INGEST", "DECOMPOSE", "BUILD", "RENDER", "VERIFY",
  "TRIAGE", "REPAIR", "REGRESSION", "CHECKPOINT", "ACCEPT", "ESCALATE",
];

const fixedFixture = Object.freeze({
  runId: FIXED_RUN_ID,
  requirement: "做一个支持城市筛选和收藏的青年活动页",
  style: "明亮克制，像会长期使用的创造工具",
});

const app = document.querySelector("#app");
let renderGeneration = 0;
let lastResponseWasReplay = false;

class ApiRequestError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = status;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeText(value, fallback = "未返回", maxLength = 160) {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim();
  if (!normalized) return fallback;
  return Array.from(normalized).slice(0, maxLength).join("");
}

function safeRunId(value, fallback = null) {
  if (typeof value !== "string") return fallback;
  let normalized;
  try {
    normalized = decodeURIComponent(value).trim();
  } catch {
    return fallback;
  }
  return RUN_ID_PATTERN.test(normalized) ? normalized : fallback;
}

function safePublicSlug(value, fallback = null) {
  if (typeof value !== "string") return fallback;
  let normalized;
  try {
    normalized = decodeURIComponent(value).trim();
  } catch {
    return fallback;
  }
  return PUBLIC_SLUG_PATTERN.test(normalized) ? normalized : fallback;
}

function encodeRunId(runId) {
  return encodeURIComponent(runId);
}

function encodePublicSlug(slug) {
  return encodeURIComponent(slug);
}

function codePointLength(value) {
  return Array.from(value).length;
}

function getActiveRunId() {
  const fallback = IS_RECORDED ? safeRunId(runtimeConfig.latestRunId) : FIXED_RUN_ID;
  return safeRunId(sessionStorage.getItem("forgeproof.runId"), fallback);
}

function applyRuntimeBanner() {
  const banner = document.querySelector(".mode-banner");
  const strong = banner?.querySelector("strong");
  const detail = banner?.querySelector("span");
  if (strong) strong.textContent = EVIDENCE_CLASSIFICATION === MODE
    ? MODE
    : `${MODE} · ${EVIDENCE_CLASSIFICATION}`;
  if (detail) detail.textContent = IS_RECORDED
    ? "已验证记录包的本机只读回放；断网时明确标记缓存状态"
    : "仅用于 Phase A 结构验收，不是实际模型运行或比赛证据";
  banner?.classList.toggle("is-recorded", IS_RECORDED);
}

function rememberRun(runId, requirement, style, origin) {
  sessionStorage.setItem("forgeproof.runId", runId);
  sessionStorage.setItem("forgeproof.requirement", requirement);
  sessionStorage.setItem("forgeproof.style", style);
  sessionStorage.setItem("forgeproof.runOrigin", origin);
}

function clearRunSession() {
  sessionStorage.removeItem("forgeproof.runId");
  sessionStorage.removeItem("forgeproof.requirement");
  sessionStorage.removeItem("forgeproof.style");
  sessionStorage.removeItem("forgeproof.runOrigin");
}

function requestErrorCode(error) {
  return error instanceof ApiRequestError ? error.code : "NETWORK_UNAVAILABLE";
}

function friendlyError(scope, error) {
  const code = requestErrorCode(error);
  const known = {
    INPUT_INVALID: "服务端拒绝了输入，请检查需求卡与风格描述。",
    RUN_ALREADY_ACTIVE: "已有 Run 正在执行，本次没有创建新的 Run。",
    EVO_UNAVAILABLE: "运行源当前不可用，本次没有创建 Run。",
    RUN_NOT_FOUND: "服务端没有找到这个 Run。",
    PROOF_NOT_FOUND: "服务端尚未形成该 Run 的 Proof。",
    PUBLIC_EVIDENCE_NOT_FOUND: "服务端没有找到该公开证据。",
    PUBLIC_EVIDENCE_INVALID: "公开证据未通过服务端校验。",
    MANIFEST_INVALID: "Manifest 或 Proof 未通过服务端校验，页面已停止展示结论。",
    DEMO_RESET_DISABLED: "当前环境没有启用 Demo reset。",
    DEMO_RESET_FAILED: "Demo reset 健康检查失败，本地状态未清理。",
    FORBIDDEN: "当前会话没有 Demo reset 权限，本地状态未清理。",
    TIMEOUT: "服务端响应超时。",
    RESPONSE_INVALID: "服务端返回了无法验证的响应。",
    MODE_MISMATCH: `响应模式与本机 ${MODE} 运行源不一致，页面已拒绝加载。`,
    NETWORK_UNAVAILABLE: "服务端连接失败。",
  };
  const prefix = scope === "create"
    ? "创建失败，本次没有生成 run_id。"
    : scope === "reset"
      ? "重置失败。"
      : "读取失败，页面没有使用本地数据冒充服务端结果。";
  return { code, message: `${prefix}${known[code] ? ` ${known[code]}` : " 请稍后重试。"}` };
}

async function apiJson(path, init = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(path, {
      ...init,
      headers: { Accept: "application/json", ...(init.headers || {}) },
      signal: controller.signal,
    });
    let envelope;
    try {
      envelope = await response.json();
    } catch {
      throw new ApiRequestError("RESPONSE_INVALID", response.status);
    }
    if (!response.ok) {
      const code = isRecord(envelope?.error)
        ? safeText(envelope.error.code, "REQUEST_FAILED", 64)
        : "REQUEST_FAILED";
      throw new ApiRequestError(code, response.status);
    }
    if (!isRecord(envelope) || !("data" in envelope)) {
      throw new ApiRequestError("RESPONSE_INVALID", response.status);
    }
    lastResponseWasReplay = response.headers.get("X-ForgeProof-Replay") === "service-worker-cache";
    return envelope.data;
  } catch (error) {
    if (error instanceof ApiRequestError) throw error;
    if (error?.name === "AbortError") throw new ApiRequestError("TIMEOUT");
    throw new ApiRequestError("NETWORK_UNAVAILABLE");
  } finally {
    window.clearTimeout(timeout);
  }
}

function normalizeOfflineRun(data, expectedRunId = null) {
  if (!isRecord(data)) throw new ApiRequestError("RESPONSE_INVALID");
  const runId = safeRunId(data.runId);
  if (!runId || (expectedRunId && runId !== expectedRunId)) {
    throw new ApiRequestError("RESPONSE_INVALID");
  }
  if (data.mode !== MODE) throw new ApiRequestError("MODE_MISMATCH");
  const round = Number.isSafeInteger(data.round) && data.round >= 0 ? data.round : 0;
  return {
    runId,
    mode: MODE,
    status: safeText(data.status, "UNKNOWN", 64),
    terminalStatus: data.terminalStatus == null ? null : safeText(data.terminalStatus, "UNKNOWN", 64),
    round,
    timing: isRecord(data.timing) ? data.timing : null,
    cost: isRecord(data.cost) ? data.cost : null,
    findings: Array.isArray(data.findings) ? data.findings.filter(isRecord) : [],
    offlineReplay: lastResponseWasReplay,
  };
}

function normalizeOfflineResult(data, expectedRunId = null) {
  if (!isRecord(data)) throw new ApiRequestError("RESPONSE_INVALID");
  const run = normalizeOfflineRun(data.run, expectedRunId);
  if (!isRecord(data.proof) || data.proof.sourceMode !== MODE || data.proof.runId !== run.runId) {
    const mismatch = isRecord(data.proof) && data.proof.sourceMode && data.proof.sourceMode !== MODE;
    throw new ApiRequestError(mismatch ? "MODE_MISMATCH" : "RESPONSE_INVALID");
  }

  const metrics = {};
  if (isRecord(data.proof.metrics)) {
    for (const [key, value] of Object.entries(data.proof.metrics)) {
      if (/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) && typeof value === "number" && Number.isFinite(value)) {
        metrics[key] = IS_FIXTURE && key === "finalGatePassed" ? 0 : value;
      }
    }
  }

  const claims = (Array.isArray(data.proof.claims) ? data.proof.claims : [])
    .filter(isRecord)
    .map((claim) => ({
      claimKey: safeText(claim.claimKey, "unknown_claim", 80),
      status: IS_FIXTURE
        ? "INCOMPLETE"
        : ["PASS", "FAIL", "INCOMPLETE"].includes(claim.status) ? claim.status : "INCOMPLETE",
      ruleVersion: safeText(claim.ruleVersion, "未返回", 32),
      evidenceRefs: Array.isArray(claim.evidenceRefs)
        ? claim.evidenceRefs
            .filter((value) => typeof value === "string")
            .slice(0, 24)
            .map((value) => safeText(value, "", 100))
        : [],
    }));

  return {
    run,
    finalArtifact: isRecord(data.finalArtifact) ? data.finalArtifact : null,
    rounds: Array.isArray(data.rounds) ? data.rounds.filter(isRecord) : [],
    repairs: Array.isArray(data.repairs) ? data.repairs.filter(isRecord) : [],
    longRun: isRecord(data.longRun) ? data.longRun : null,
    evidenceRun: IS_RECORDED ? normalizeEvidenceRun(data.evidenceRun) : null,
    proof: {
      runId: run.runId,
      sourceMode: MODE,
      manifestHash: /^[a-f0-9]{64}$/u.test(data.proof.manifestHash) ? data.proof.manifestHash : "未返回",
      valid: data.proof.valid === true,
      metrics,
      claims,
      validationErrors: Array.isArray(data.proof.validationErrors) ? data.proof.validationErrors.filter(isRecord) : [],
    },
    passport: !IS_FIXTURE && isRecord(data.passport) && data.passport.status === "PUBLISHED"
      ? {
          status: "PUBLISHED",
          slug: safeText(data.passport.slug, "未返回", 128),
          url: safeText(data.passport.url, "", 512),
        }
      : null,
    offlineReplay: run.offlineReplay,
  };
}

function optionalFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function safeEvidenceDownloadUrl(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!/^\/api\/forgeproof\//u.test(normalized) || /(?:^|\/|%2f)\.\.(?:\/|%2f|$)/iu.test(normalized)) return null;
  let parsed;
  try {
    parsed = new URL(normalized, "http://forgeproof.local");
  } catch {
    return null;
  }
  if (parsed.origin !== "http://forgeproof.local" || parsed.hash ||
      !/^\/api\/forgeproof\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/u.test(parsed.pathname)) return null;
  const allowedQueryKeys = new Set(["offset", "limit", "tail", "stream"]);
  for (const [key, queryValue] of parsed.searchParams) {
    if (!allowedQueryKeys.has(key) || !/^[A-Za-z0-9._-]{1,80}$/u.test(queryValue)) return null;
  }
  return `${parsed.pathname}${parsed.search}`;
}

function normalizeEvidenceRun(value) {
  if (!isRecord(value) || value.classification !== "RECORDED_ACTUAL_RUN") return null;
  const converter = isRecord(value.converter) && value.converter.status === "REJECTED"
    ? {
        status: "REJECTED",
        code: safeText(value.converter.code, "CONVERTER_REJECTED", 96),
        message: safeText(value.converter.message, "Recorded bundle conversion was rejected.", 500),
      }
    : null;
  const series = (Array.isArray(value.series) ? value.series : [])
    .filter(isRecord)
    .map((point) => ({
      elapsedMs: optionalFiniteNumber(point.elapsedMs),
      eventCount: optionalFiniteNumber(point.eventCount),
      metricCount: optionalFiniteNumber(point.metricCount),
      recoveryCount: optionalFiniteNumber(point.recoveryCount),
    }))
    .filter((point) => point.elapsedMs !== null && point.eventCount !== null)
    .slice(0, 240);
  const logTail = (Array.isArray(value.logTail) ? value.logTail : [])
    .filter(isRecord)
    .map((entry) => ({
      seq: optionalFiniteNumber(entry.seq),
      kind: safeText(entry.kind, "EVENT", 64),
      wallClockMs: optionalFiniteNumber(entry.wallClockMs),
      message: safeText(entry.message, "", 500),
    }))
    .filter((entry) => entry.seq !== null)
    .slice(-80);
  const downloads = (Array.isArray(value.downloads) ? value.downloads : [])
    .filter(isRecord)
    .map((entry) => ({
      label: safeText(entry.label, "下载证据", 80),
      kind: safeText(entry.kind, "EVIDENCE", 40),
      url: safeEvidenceDownloadUrl(entry.url),
    }))
    .filter((entry) => entry.url !== null)
    .slice(0, 12);
  return {
    classification: "RECORDED_ACTUAL_RUN",
    status: safeText(value.status, "UNKNOWN", 64),
    durationMs: optionalFiniteNumber(value.durationMs),
    eventCount: optionalFiniteNumber(value.eventCount),
    metricCount: optionalFiniteNumber(value.metricCount),
    recoveryCount: optionalFiniteNumber(value.recoveryCount),
    maximumObservedGapMs: optionalFiniteNumber(value.maximumObservedGapMs),
    totalCost: optionalFiniteNumber(value.totalCost),
    eventHeadHash: /^[a-f0-9]{64}$/u.test(value.eventHeadHash) ? value.eventHeadHash : null,
    reportSha256: /^[a-f0-9]{64}$/u.test(value.reportSha256) ? value.reportSha256 : null,
    converter,
    series,
    logTail,
    downloads,
  };
}

function normalizeOfflinePublicResult(data, expectedSlug) {
  if (!isRecord(data) || data.slug !== expectedSlug) {
    throw new ApiRequestError("RESPONSE_INVALID");
  }
  return normalizeOfflineResult(data);
}

function routeFor(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { name: "home" };
  if (path === "/demo") return { name: "demo" };
  const resultMatch = path.match(/^\/runs\/([^/]+)\/result$/u);
  if (resultMatch) {
    const runId = safeRunId(resultMatch[1]);
    return runId ? { name: "result", runId } : { name: "not-found" };
  }
  const runMatch = path.match(/^\/runs\/([^/]+)$/u);
  if (runMatch) {
    const runId = safeRunId(runMatch[1]);
    return runId ? { name: "run", runId } : { name: "not-found" };
  }
  const publicMatch = path.match(/^\/p\/([^/]+)$/u);
  if (publicMatch) {
    const slug = safePublicSlug(publicMatch[1]);
    return slug ? { name: "public", slug } : { name: "not-found" };
  }
  return { name: "not-found" };
}

function header(context = IS_RECORDED ? "Recorded actual run" : "Phase A 集成基础版") {
  return `<header class="topbar">
    <a class="brand" href="/" data-link aria-label="ForgeProof 首页">
      <span class="brand-mark" aria-hidden="true">FP</span><span>ForgeProof</span>
    </a>
    <span class="phase-label">${escapeHtml(context)}</span>
  </header>`;
}

function truthNotice(message, sourceState = "Gateway 状态待读取") {
  return `<div class="notice" data-source-notice>
    <span><strong>事实边界：</strong>${escapeHtml(message)}</span>
    <span class="mono">${escapeHtml(sourceState)}</span>
  </div>`;
}

function errorNotice(scope, error, retryId = "") {
  const detail = friendlyError(scope, error);
  return `<div class="notice is-error" role="alert">
    <span><strong>${escapeHtml(detail.message)}</strong><br /><span class="mono">${escapeHtml(detail.code)}</span></span>
    ${retryId ? `<button class="secondary-button compact-button" id="${retryId}" type="button">重试</button>` : ""}
  </div>`;
}

function shell(content, context) {
  return `<div class="shell">${header(context)}${content}</div>`;
}

function renderHome() {
  const recordedRequirement = IS_RECORDED ? safeText(runtimeConfig.requirementCard, "已记录需求", 2_000) : "";
  const recordedStyle = IS_RECORDED ? safeText(runtimeConfig.styleReference, "已记录风格", 400) : "";
  app.innerHTML = shell(`<main class="page">
    <div class="home-grid">
      <section class="hero-copy" aria-labelledby="home-title">
        <p class="eyebrow">验真进化场 · ${IS_RECORDED ? "Recorded demo" : "Phase A"}</p>
        <h1 id="home-title">ForgeProof</h1>
        <p class="lede">${IS_RECORDED ? "从本机已验证记录包进入同一条 Run 旅程；Run、Proof 与统一结果始终使用同一个 run_id。" : "提交一张需求卡和一句风格描述。服务端创建唯一 Run，构建过程与 Proof 始终使用同一个 run_id。"}</p>
        <form class="request-form" id="request-form" novalidate>
          <div class="field">
            <div class="field-row"><label for="requirement">需求卡</label><span class="char-count" id="requirement-count">0 / 100</span></div>
            <textarea id="requirement" name="requirement" placeholder="不超过 100 字" required aria-describedby="requirement-help requirement-error" ${IS_RECORDED ? "readonly" : ""}>${escapeHtml(recordedRequirement)}</textarea>
            <span class="field-help" id="requirement-help">${IS_RECORDED ? "来自已记录 Manifest；回放不会新建或改写证据。" : "创建前按 Unicode 字符计数，超限时不会请求服务端。"}</span>
          </div>
          <div class="field">
            <label for="style">风格描述</label>
            <input id="style" name="style" type="text" placeholder="例如：清晰、克制、适合长期使用" required value="${escapeHtml(recordedStyle)}" ${IS_RECORDED ? "readonly" : ""} />
          </div>
          <div class="form-error" id="requirement-error" role="alert"></div>
          <button class="primary-button" id="create-run" type="submit">${IS_RECORDED ? "打开已记录运行" : "开始进化"}</button>
          <button class="secondary-button fallback-action" id="open-fixed-fixture" type="button" hidden>打开固定离线样本</button>
          <div class="health-line" aria-label="服务状态"><span class="health-dot" aria-hidden="true"></span><span id="create-state">${IS_RECORDED ? `固定 run_id：${escapeHtml(safeRunId(runtimeConfig.latestRunId, "未返回"))}` : "提交后由 Gateway 创建唯一 run_id"}</span></div>
        </form>
      </section>
      <aside aria-label="证据链结构示意"><img class="proof-visual" src="/assets/proof-grid.svg" alt="需求、构建、验证、修复和 Proof 相连的 ${MODE} 证据链" /></aside>
    </div>
  </main>`);

  const form = document.querySelector("#request-form");
  const requirement = document.querySelector("#requirement");
  const count = document.querySelector("#requirement-count");
  const error = document.querySelector("#requirement-error");
  const createButton = document.querySelector("#create-run");
  const fixedButton = document.querySelector("#open-fixed-fixture");
  const createState = document.querySelector("#create-state");

  requirement.addEventListener("input", () => {
    const length = codePointLength(requirement.value);
    count.textContent = IS_RECORDED ? `${length} 字 · recorded` : `${length} / 100`;
    requirement.setAttribute("aria-invalid", !IS_RECORDED && length > 100 ? "true" : "false");
    if (length <= 100) error.textContent = "";
  });
  requirement.dispatchEvent(new Event("input"));
  fixedButton.addEventListener("click", () => {
    rememberRun(fixedFixture.runId, fixedFixture.requirement, fixedFixture.style, "FIXED_OFFLINE_SAMPLE");
    navigate(`/runs/${encodeRunId(fixedFixture.runId)}`);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const requirementValue = requirement.value.trim();
    const styleValue = form.elements.style.value.trim();
    const requirementLength = codePointLength(requirementValue);
    const styleLength = codePointLength(styleValue);
    fixedButton.hidden = true;
    error.textContent = "";
    if (!requirementValue || !styleValue) {
      error.textContent = "请完整填写需求卡和风格描述。";
      return;
    }
    if (!IS_RECORDED && requirementLength > 100) {
      requirement.setAttribute("aria-invalid", "true");
      error.textContent = `需求卡当前为 ${requirementLength} 字，需缩减到 100 字以内。`;
      requirement.focus();
      return;
    }
    if (styleLength > 200) {
      error.textContent = "风格描述需缩减到 200 字以内。";
      return;
    }
    createButton.disabled = true;
    createButton.textContent = IS_RECORDED ? "正在校验记录包…" : "正在创建…";
    createState.textContent = IS_RECORDED ? "正在附着本机只读 Run" : "正在请求 POST /api/forgeproof/runs";
    try {
      if (IS_RECORDED) {
        const recordedRunId = safeRunId(runtimeConfig.latestRunId);
        if (!recordedRunId) throw new ApiRequestError("RUN_NOT_FOUND");
        const data = await apiJson(`/api/forgeproof/runs/${encodeRunId(recordedRunId)}`);
        const attached = normalizeOfflineRun(data, recordedRunId);
        rememberRun(attached.runId, requirementValue, styleValue, "RECORDED_READ_ONLY");
        navigate(`/runs/${encodeRunId(attached.runId)}`);
        return;
      }
      const data = await apiJson("/api/forgeproof/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requirementText: requirementValue, styleText: styleValue }),
      });
      const created = normalizeOfflineRun({ ...data, round: 0, terminalStatus: null });
      rememberRun(created.runId, requirementValue, styleValue, "SERVER_CREATED");
      navigate(`/runs/${encodeRunId(created.runId)}`);
    } catch (requestError) {
      const detail = friendlyError("create", requestError);
      error.textContent = `${detail.message} [${detail.code}]`;
      createState.textContent = IS_RECORDED ? "已记录 Run 校验未完成" : "Gateway 创建未完成";
      fixedButton.hidden = IS_RECORDED;
    } finally {
      createButton.disabled = false;
      createButton.textContent = IS_RECORDED ? "打开已记录运行" : "开始进化";
    }
  });
}

function statusStrip(runId, run = null) {
  const modeLabel = IS_FIXTURE ? "Fixture" : "Recorded";
  const cells = [
    ["run_id", runId],
    ["status", run ? `${run.status} · ${modeLabel}` : "读取中"],
    ["round", run ? String(run.round) : "读取中"],
    ["terminal", run?.terminalStatus ? `${run.terminalStatus} · ${modeLabel}` : "未返回"],
    ["mode", run?.mode || MODE],
  ];
  return `<div class="status-strip" aria-label="运行状态">${cells.map(([key, value]) =>
    `<div class="status-cell"><span class="status-key">${escapeHtml(key)}</span><span class="status-value">${escapeHtml(value)}</span></div>`).join("")}</div>`;
}

function stateTrack(currentState = null) {
  return `<ol class="state-track" aria-label="目标控制器状态结构">${STATES.map((state, index) =>
    `<li class="state-item ${state === currentState ? "is-preview" : ""}"><span class="state-index">${String(index + 1).padStart(2, "0")}</span><span class="state-name">${state}</span></li>`).join("")}</ol>`;
}

function structureTimeline() {
  return `<div class="timeline" aria-label="${MODE} 轮次结构">${[1, 2, 3].map((round) =>
    `<article class="timeline-card"><h3>Round ${round} · ${IS_FIXTURE ? "结构槽位" : "记录轨迹"}</h3><ul class="slot-list">
      <li><span>Screenshot</span><span class="slot-state">待服务端结果</span></li>
      <li><span>Asset</span><span class="slot-state">待服务端结果</span></li>
      <li><span>Verify</span><span class="slot-state">${IS_FIXTURE ? "INCOMPLETE" : "读取 Result"}</span></li>
      <li><span>Repair</span><span class="slot-state">${IS_FIXTURE ? "INCOMPLETE" : "读取 Result"}</span></li>
    </ul></article>`).join("")}</div>`;
}

function paintRun(runId, state) {
  const run = state.data || null;
  const sourceState = state.phase === "loaded" ? `Gateway · ${MODE}` : state.phase === "error" ? "Gateway 读取失败" : "Gateway 读取中";
  const currentState = run && STATES.includes(run.status) ? run.status : null;
  app.innerHTML = shell(`<main class="page">
    <div class="page-heading">
      <div><p class="eyebrow">Run workspace</p><h1>运行结构</h1></div>
      <div class="page-actions"><a class="secondary-button" href="/runs/${escapeHtml(encodeRunId(runId))}/result" data-link>查看统一结果</a></div>
    </div>
    ${truthNotice("状态、轮次和模式只从 Run API 读取；页面不通过计时器或动画模拟进度。", sourceState)}
    ${state.phase === "error" ? errorNotice("read", state.error, "retry-run") : ""}
    ${statusStrip(runId, run)}
    <div class="run-layout">
      <section class="surface" aria-labelledby="preview-title">
        <div class="surface-header"><h2 id="preview-title">当前成品</h2><span class="tag">${state.phase === "loaded" ? EVIDENCE_CLASSIFICATION : "待读取"}</span></div>
        <div class="preview-stage"><div class="preview-empty">
          <img src="/assets/proof-grid.svg" alt="ForgeProof ${MODE} 证据链结构示意" />
          <h2>${state.phase === "loaded" ? `服务端状态：${escapeHtml(run.status)}` : state.phase === "error" ? "服务端 Run 不可用" : "正在读取服务端 Run"}</h2>
          <p class="empty-copy">${state.phase === "loaded" ? `Round ${run.round}；公开 Finding ${run.findings.length} 项。数据模式为 ${MODE}。` : "未接收服务端响应前不显示运行事实。"}</p>
        </div></div>
      </section>
      <aside class="surface" aria-labelledby="states-title">
        <div class="surface-header"><h2 id="states-title">12 状态目标结构</h2><span class="tag">${MODE}</span></div>
        ${stateTrack(currentState)}
      </aside>
    </div>
    ${structureTimeline()}
    <p class="quiet">高亮仅对应服务端返回的 status；页面不通过动画补写任何中间进度。</p>
  </main>`, `Run · ${runId}`);
  document.querySelector("#retry-run")?.addEventListener("click", () => beginRunLoad(runId));
}

async function beginRunLoad(runId) {
  const generation = ++renderGeneration;
  paintRun(runId, { phase: "loading" });
  try {
    const data = await apiJson(`/api/forgeproof/runs/${encodeRunId(runId)}`);
    const run = normalizeOfflineRun(data, runId);
    if (generation === renderGeneration) paintRun(runId, { phase: "loaded", data: run });
  } catch (error) {
    if (generation === renderGeneration) paintRun(runId, { phase: "error", error });
  }
}

function valueFromRecord(record, key, fallback = "未返回") {
  if (!isRecord(record)) return fallback;
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return safeText(value, fallback, 120);
}

function shortHash(value) {
  const text = safeText(value, "未返回", 80);
  return /^[a-f0-9]{64}$/u.test(text) ? `${text.slice(0, 12)}…${text.slice(-8)}` : text;
}

function resultRoundTimeline(rounds) {
  if (!rounds.length) return `<div class="empty-panel compact-empty"><div><strong>没有服务端 Round</strong><p class="empty-copy">Result API 返回了空数组。</p></div></div>`;
  return `<div class="timeline result-timeline">${rounds.map((round, index) => {
    const artifacts = Array.isArray(round.artifacts) ? round.artifacts.filter(isRecord) : [];
    const findings = Array.isArray(round.findings) ? round.findings.filter(isRecord) : [];
    const repairs = Array.isArray(round.repairs) ? round.repairs.filter(isRecord) : [];
    const regressions = Array.isArray(round.regressions) ? round.regressions.filter(isRecord) : [];
    const number = Number.isSafeInteger(round.round) ? round.round : index + 1;
    return `<article class="timeline-card"><h3>Round ${escapeHtml(number)} · ${IS_FIXTURE ? "Fixture" : "Recorded"}</h3><ul class="slot-list">
      <li><span>Artifacts</span><span class="slot-state">${artifacts.length}</span></li>
      <li><span>Findings</span><span class="slot-state">${findings.length}</span></li>
      <li><span>Repairs</span><span class="slot-state">${repairs.length}</span></li>
      <li><span>Regressions</span><span class="slot-state">${regressions.length}</span></li>
    </ul></article>`;
  }).join("")}</div>`;
}

function claimsGrid(claims) {
  if (!claims.length) return `<div class="empty-panel compact-empty"><div><strong>没有 Claim</strong><p class="empty-copy">客户端不会补写 Claim。</p></div></div>`;
  return `<div class="claims-grid">${claims.map((claim) => `<article class="claim">
    <div class="claim-top"><span class="claim-key">${escapeHtml(claim.claimKey)}</span><span class="tag">${escapeHtml(claim.status)}</span></div>
    <p>${IS_FIXTURE ? "Fixture Claim 固定失败关闭" : "记录包 Claim 原样投影"}；服务端 evidenceRefs 共 ${claim.evidenceRefs.length} 项。</p>
    <span class="mono quiet">ruleVersion: ${escapeHtml(claim.ruleVersion)}</span>
  </article>`).join("")}</div>`;
}

function metricsGrid(metrics) {
  const entries = Object.entries(metrics);
  if (!entries.length) return `<div class="empty-panel compact-empty"><div><strong>没有 Proof Metrics</strong><p class="empty-copy">客户端不会生成替代数值。</p></div></div>`;
  return `<div class="metrics-grid">${entries.map(([key, value]) => `<article class="metric">
    <span class="eyebrow">${escapeHtml(key)}</span><span class="metric-value">${escapeHtml(value)}</span>
    <p>${IS_FIXTURE && key === "finalGatePassed" ? "OFFLINE_FIXTURE 强制为 0。" : `来自服务端 Proof 的 ${MODE} 指标。`}</p>
  </article>`).join("")}</div>`;
}

function findReplacement(result) {
  for (const round of result.rounds) {
    const artifacts = Array.isArray(round.artifacts) ? round.artifacts.filter(isRecord) : [];
    const replacement = artifacts.find((artifact) => typeof artifact.replacesArtifactId === "string");
    if (replacement) return {
      oldId: safeText(replacement.replacesArtifactId),
      newId: safeText(replacement.artifactId),
      newHash: shortHash(replacement.sha256),
    };
  }
  return null;
}

function evidenceSparkline(series) {
  if (series.length < 2) {
    return `<div class="evidence-chart-empty">服务端未返回足够的曲线采样点。</div>`;
  }
  const maxElapsed = Math.max(...series.map((point) => point.elapsedMs), 1);
  const maxEvents = Math.max(...series.map((point) => point.eventCount), 1);
  const points = series.map((point) => {
    const x = 2 + (point.elapsedMs / maxElapsed) * 96;
    const y = 38 - (point.eventCount / maxEvents) * 34;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
  return `<div class="evidence-chart" role="img" aria-label="累计事件随运行时间增长曲线">
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points}" /></svg>
    <div class="chart-axis"><span>0 ms</span><span>${escapeHtml(String(maxElapsed))} ms</span></div>
  </div>`;
}

function evidenceRunSection(evidence) {
  if (!evidence) return "";
  const converterNotice = evidence.converter
    ? `<div class="converter-rejection" role="alert">
        <span><strong>CONVERTER REJECTED</strong><br />${escapeHtml(evidence.converter.message)}</span>
        <span class="mono">${escapeHtml(evidence.converter.code)}</span>
      </div>`
    : `<div class="notice evidence-boundary"><span><strong>转换结论未返回：</strong>该运行只作为长跑与恢复证据展示。</span><span class="mono">CONVERSION STATUS UNKNOWN</span></div>`;
  const tail = evidence.logTail.length
    ? `<ol class="log-tail" aria-label="v4 原始日志尾部">${evidence.logTail.map((entry) => `<li>
        <span class="log-seq">#${escapeHtml(String(entry.seq))}</span>
        <span class="log-kind">${escapeHtml(entry.kind)}</span>
        <span class="log-message">${escapeHtml(entry.message || (entry.wallClockMs === null ? "" : `wall_clock_ms=${entry.wallClockMs}`))}</span>
      </li>`).join("")}</ol>`
    : `<div class="evidence-chart-empty">服务端未返回日志尾部；请使用下方原始日志下载入口。</div>`;
  const downloads = evidence.downloads.length
    ? `<div class="evidence-downloads">${evidence.downloads.map((entry) => `<a class="secondary-button compact-button" href="${escapeHtml(entry.url)}" download><span>${escapeHtml(entry.label)}</span><small>${escapeHtml(entry.kind)}</small></a>`).join("")}</div>`
    : `<p class="quiet">后端尚未发布可下载证据文件。</p>`;
  return `<section class="section-block evidence-run-section" data-evidence-run="v4">
    <div class="section-header"><div><p class="eyebrow">Durable run evidence</p><h2>v4 连续运行日志</h2></div><span class="tag recorded-tag">RECORDED_ACTUAL_RUN</span></div>
    ${converterNotice}
    <p class="evidence-scope-note">该记录证明 60 分钟连续运行与恢复事实；converter 拒绝意味着它不构成真实三轮成品或 Phase B 通过结论。</p>
    <div class="section-content evidence-summary-grid">
      <article class="metric"><span class="eyebrow">Duration</span><span class="metric-value">${escapeHtml(evidence.durationMs === null ? "未返回" : `${evidence.durationMs} ms`)}</span><p>来自后端安装的原始 long-run report。</p></article>
      <article class="metric"><span class="eyebrow">Events / Metrics</span><span class="metric-value">${escapeHtml(`${evidence.eventCount ?? "-"} / ${evidence.metricCount ?? "-"}`)}</span><p>原始 JSONL 的重算计数。</p></article>
      <article class="metric"><span class="eyebrow">Recovery</span><span class="metric-value">${escapeHtml(String(evidence.recoveryCount ?? "未返回"))}</span><p>恢复事件；不是人工补写。</p></article>
      <article class="metric"><span class="eyebrow">Maximum gap</span><span class="metric-value">${escapeHtml(evidence.maximumObservedGapMs === null ? "未返回" : `${evidence.maximumObservedGapMs} ms`)}</span><p>相邻持久化事件的最大观测间隔。</p></article>
    </div>
    <div class="evidence-ledger">
      <div><span>status</span><strong>${escapeHtml(evidence.status)}</strong></div>
      <div><span>recorded cost</span><strong>${escapeHtml(String(evidence.totalCost ?? "未返回"))}</strong></div>
      <div><span>event head</span><strong class="mono">${escapeHtml(shortHash(evidence.eventHeadHash || "未返回"))}</strong></div>
      <div><span>report sha256</span><strong class="mono">${escapeHtml(shortHash(evidence.reportSha256 || "未返回"))}</strong></div>
    </div>
    <div class="evidence-detail-grid">
      <div class="evidence-chart-panel"><div class="evidence-panel-title"><strong>累计事件曲线</strong><span>${evidence.series.length} samples</span></div>${evidenceSparkline(evidence.series)}</div>
      <div class="evidence-log-panel"><div class="evidence-panel-title"><strong>日志尾部</strong><span>${evidence.logTail.length} lines</span></div>${tail}</div>
    </div>
    <div class="evidence-download-row"><div><strong>原始证据下载</strong><p class="quiet">下载由后端白名单路由提供，文件内容不在浏览器中改写。</p></div>${downloads}</div>
  </section>`;
}

function resultSections(result, readOnly = false) {
  const run = result.run;
  const artifact = result.finalArtifact;
  const replacement = findReplacement(result);
  const longRun = result.longRun;
  const cost = isRecord(longRun?.cost) ? longRun.cost : null;
  const checkpoints = Array.isArray(longRun?.checkpoints) ? longRun.checkpoints.length : 0;
  const finalArtifactId = artifact ? safeText(artifact.artifactId) : "未返回";
  const finalArtifactHash = artifact ? shortHash(artifact.sha256) : "未返回";
  const regressionCount = result.rounds.reduce((total, round) =>
    total + (Array.isArray(round.regressions) ? round.regressions.length : 0), 0);
  const terminal = IS_FIXTURE ? "INCOMPLETE" : (run.terminalStatus || run.status);
  const passportLabel = result.passport
    ? `${safeText(result.passport.status)} · ${safeText(result.passport.slug)}`
    : IS_FIXTURE ? "null · Fixture 不发布" : "null · 服务端未返回公开 Snapshot";
  return `<div class="result-lead">
    <section class="empty-panel" aria-labelledby="final-product-title"><div>
      <p class="eyebrow">Final artifact · ${IS_FIXTURE ? "Fixture" : "Recorded"}</p><h3 id="final-product-title">${escapeHtml(finalArtifactId)}</h3>
      <p class="empty-copy">${artifact ? `kind: ${escapeHtml(safeText(artifact.kind))} · sha256: ${escapeHtml(finalArtifactHash)}` : "Result API 未返回 finalArtifact；客户端未创建占位成品。"}</p>
    </div></section>
    <aside class="terminal-panel">
      <span class="terminal-state">${escapeHtml(terminal)}</span>
      <div><p class="eyebrow">Server ${IS_FIXTURE ? "fixture" : "recorded"} status</p><strong>${escapeHtml(run.status)} · ${IS_FIXTURE ? "Fixture" : "Recorded"}</strong></div>
      <p class="quiet">Proof schema valid: ${result.proof.valid ? "true" : "false"}；passport: ${escapeHtml(passportLabel)}。</p>
      ${readOnly || !IS_FIXTURE ? "" : `<a href="/p/${DEFAULT_SLUG}" data-link>打开只读外部验证投影</a>`}
    </aside>
  </div>
  ${evidenceRunSection(result.evidenceRun)}
  <section class="section-block">
    <div class="section-header"><h2>Manifest / 版本投影</h2><span class="tag">SERVER ${IS_FIXTURE ? "FIXTURE" : "RECORD"}</span></div>
    <div class="section-content"><dl class="detail-grid">
      <div class="detail-row"><dt>run_id</dt><dd>${escapeHtml(run.runId)}</dd></div>
      <div class="detail-row"><dt>mode</dt><dd>${MODE}</dd></div>
      <div class="detail-row"><dt>terminal</dt><dd>${escapeHtml(run.terminalStatus || "未返回")}</dd></div>
      <div class="detail-row"><dt>manifest hash</dt><dd>${escapeHtml(shortHash(result.proof.manifestHash))}</dd></div>
      <div class="detail-row"><dt>rounds</dt><dd>${result.rounds.length}</dd></div>
      <div class="detail-row"><dt>passport</dt><dd>${escapeHtml(passportLabel)}</dd></div>
    </dl></div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>Round 轨迹</h2><span class="tag">${MODE}</span></div>
    <div class="section-content">${resultRoundTimeline(result.rounds)}</div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>素材 replacement edge</h2><span class="tag">${IS_FIXTURE ? "INCOMPLETE CLAIM" : "RECORDED EDGE"}</span></div>
    <div class="section-content comparison-grid">
      <div class="comparison-slot"><div><strong>Before</strong><span class="quiet">${escapeHtml(replacement?.oldId || "服务端未返回 replacement edge")}</span></div></div>
      <div class="comparison-slot"><div><strong>After</strong><span class="quiet">${escapeHtml(replacement ? `${replacement.newId} · ${replacement.newHash}` : "不补写新素材")}</span></div></div>
    </div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>修复与回归</h2><span class="tag">${IS_FIXTURE ? "FIXTURE COUNTS" : "RECORDED COUNTS"}</span></div>
    <div class="section-content metrics-grid">
      <article class="metric"><span class="eyebrow">Repairs</span><span class="metric-value">${result.repairs.length}</span><p>来自 Result API，客户端未补写。</p></article>
      <article class="metric"><span class="eyebrow">Regressions</span><span class="metric-value">${regressionCount}</span><p>${IS_FIXTURE ? "Fixture verdict 不提升比赛 Gate。" : "来自已验证记录包。"}</p></article>
    </div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>长程结构数据</h2><span class="tag">${MODE}</span></div>
    <div class="section-content metrics-grid">
      <article class="metric"><span class="eyebrow">Unattended minutes</span><span class="metric-value">${escapeHtml(valueFromRecord(longRun, "unattendedMinutes"))}</span><p>${IS_FIXTURE ? "服务端 Fixture 数值，不是 60 分钟真实运行证据。" : "来自已验证 Manifest。"}</p></article>
      <article class="metric"><span class="eyebrow">Human events</span><span class="metric-value">${escapeHtml(valueFromRecord(longRun, "humanEventsBetweenRounds"))}</span><p>仅投影 Manifest 字段。</p></article>
      <article class="metric"><span class="eyebrow">Checkpoints</span><span class="metric-value">${checkpoints}</span><p>服务端 Result 中的结构记录数量。</p></article>
      <article class="metric"><span class="eyebrow">Cost</span><span class="metric-value">${escapeHtml(cost ? `${valueFromRecord(cost, "amount")} ${valueFromRecord(cost, "currency", "")}`.trim() : "未返回")}</span><p>仅展示服务端账本。</p></article>
    </div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>Proof Metrics</h2><span class="tag">SERVER COMPUTED</span></div>
    <div class="section-content">${metricsGrid(result.proof.metrics)}</div>
  </section>
  <section class="section-block">
    <div class="section-header"><h2>Claims</h2><span class="tag">${IS_FIXTURE ? "ALL INCOMPLETE" : "SERVER RECORDED"}</span></div>
    <div class="section-content">${claimsGrid(result.proof.claims)}</div>
  </section>`;
}

function paintResult(runId, state, readOnly = false, slug = DEFAULT_SLUG) {
  const sourceLabel = readOnly ? "Gateway Public Evidence" : "Gateway Result";
  const sourceState = state.phase === "loaded" ? `${sourceLabel} · ${MODE}` : state.phase === "error" ? `${sourceLabel} 读取失败` : `${sourceLabel} 读取中`;
  const context = readOnly ? `Public proof · ${slug}` : `Result · ${runId}`;
  app.innerHTML = shell(`<main class="page">
    <div class="page-heading">
      <div><p class="eyebrow">${readOnly ? "Public verification" : "Unified result"}</p><h1>${readOnly ? "外部验证投影" : "同一份结果"}</h1></div>
      ${readOnly ? "" : `<div class="page-actions"><a class="secondary-button" href="/runs/${escapeHtml(encodeRunId(runId))}" data-link>返回运行结构</a></div>`}
    </div>
    ${truthNotice(
      readOnly
        ? "这是服务端 Fixture Result 的只读投影，不是已发布 BPP Snapshot。"
        : IS_FIXTURE
          ? "Manifest 投影、Proof Metrics 与 Claims 只从 Result API 读取；Fixture Claims 固定为 INCOMPLETE。"
          : "Manifest、Proof Metrics、Claims 与 Snapshot 状态只从已验证记录包和 Result API 读取。",
      sourceState
    )}
    ${state.phase === "loaded" && state.data.offlineReplay ? `<div class="notice replay-notice" role="status"><span><strong>断网回放：</strong>当前展示已在在线阶段通过 Runtime 校验并缓存的 RECORDED_ACTUAL_RUN；恢复连接后会重新校验。</span><span class="mono">SERVICE_WORKER_CACHE</span></div>` : ""}
    ${readOnly ? `<div class="readonly-bar"><span class="lock-mark" aria-hidden="true">RO</span><span>只读视图 · slug: <span class="mono">${escapeHtml(slug)}</span> · 不提供原 Run 修改能力</span></div>` : ""}
    ${state.phase === "error" ? errorNotice("read", state.error, "retry-result") : ""}
    ${state.phase === "loaded" ? `<div class="section-stack">${resultSections(state.data, readOnly)}</div>` :
      `<section class="empty-panel loading-panel"><div><p class="eyebrow">Result API</p><h3>${state.phase === "error" ? "结果不可用" : "正在读取服务端结果"}</h3><p class="empty-copy">客户端不会生成替代 Manifest、Metrics 或 Claims。</p></div></section>`}
  </main>`, context);
  document.querySelector("#retry-result")?.addEventListener("click", () => {
    if (readOnly) beginPublicResultLoad(slug);
    else beginResultLoad(runId);
  });
}

async function beginResultLoad(runId) {
  const generation = ++renderGeneration;
  paintResult(runId, { phase: "loading" });
  try {
    const data = await apiJson(`/api/forgeproof/runs/${encodeRunId(runId)}/result`);
    const result = normalizeOfflineResult(data, runId);
    if (generation === renderGeneration) paintResult(runId, { phase: "loaded", data: result });
  } catch (error) {
    if (generation === renderGeneration) paintResult(runId, { phase: "error", error });
  }
}

async function beginPublicResultLoad(slug) {
  const generation = ++renderGeneration;
  paintResult(null, { phase: "loading" }, true, slug);
  try {
    const data = await apiJson(`/api/forgeproof/public/${encodePublicSlug(slug)}`);
    const result = normalizeOfflinePublicResult(data, slug);
    if (generation === renderGeneration) paintResult(result.run.runId, { phase: "loaded", data: result }, true, slug);
  } catch (error) {
    if (generation === renderGeneration) paintResult(null, { phase: "error", error }, true, slug);
  }
}

function demoEvidencePanel(state) {
  if (state.phase === "loaded") return evidenceRunSection(state.data);
  if (state.phase === "unavailable") {
    return `<section class="section-block demo-evidence-state" aria-labelledby="demo-evidence-title">
      <div class="section-header"><div><p class="eyebrow">Durable run evidence</p><h2 id="demo-evidence-title">v4 连续运行日志</h2></div><span class="tag">NOT CONFIGURED</span></div>
      <div class="section-content"><div class="evidence-chart-empty" role="status">当前服务未安装 v4 日志源；页面不会请求日志 API，也不会使用 Fixture 数据替代。</div></div>
    </section>`;
  }
  if (state.phase === "error") {
    const detail = friendlyError("read", state.error);
    return `<section class="section-block demo-evidence-state" aria-labelledby="demo-evidence-title">
      <div class="section-header"><div><p class="eyebrow">Durable run evidence</p><h2 id="demo-evidence-title">v4 连续运行日志</h2></div><span class="tag">NOT CONFIGURED</span></div>
      <div class="notice is-error" role="alert"><span><strong>v4 日志未配置或读取失败。</strong><br />页面未使用 Fixture 数据替代。</span><span class="mono">${escapeHtml(detail.code)}</span></div>
      <div class="section-content"><button class="secondary-button compact-button" id="retry-demo-evidence" type="button">重试日志读取</button></div>
    </section>`;
  }
  return `<section class="section-block demo-evidence-state" aria-labelledby="demo-evidence-title">
    <div class="section-header"><div><p class="eyebrow">Durable run evidence</p><h2 id="demo-evidence-title">v4 连续运行日志</h2></div><span class="tag">READING</span></div>
    <div class="section-content"><div class="evidence-chart-empty" role="status">正在从 Gateway 读取已安装的 v4 summary；不会回退到 Fixture。</div></div>
  </section>`;
}

async function fetchRecordedEvidenceSummary() {
  const data = await apiJson("/api/forgeproof/recorded-run/summary");
  const evidence = normalizeEvidenceRun(data);
  if (!evidence) throw new ApiRequestError("RESPONSE_INVALID");
  return evidence;
}

async function beginDemoLoad() {
  const generation = ++renderGeneration;
  if (!RECORDED_EVIDENCE_AVAILABLE) {
    renderDemo({ phase: "unavailable" });
    return;
  }
  renderDemo({ phase: "loading" });
  try {
    const evidence = await fetchRecordedEvidenceSummary();
    if (generation === renderGeneration) renderDemo({ phase: "loaded", data: evidence });
  } catch (error) {
    if (generation === renderGeneration) renderDemo({ phase: "error", error });
  }
}

function renderDemo(evidenceState = { phase: "loading" }) {
  const backup = isRecord(runtimeConfig.demoBackup) ? runtimeConfig.demoBackup : {};
  const latestRunId = safeRunId(runtimeConfig.latestRunId);
  const backupPanel = IS_RECORDED
    ? `<section class="surface demo-backup" aria-labelledby="demo-backup-title">
        <div class="surface-header"><h2 id="demo-backup-title">105 秒预录备份</h2><span class="tag">${backup.available === true ? "VERIFIED FILE" : "NOT INSTALLED"}</span></div>
        ${backup.available === true
          ? `<video id="demo-backup-video" controls preload="metadata" src="${escapeHtml(backup.videoUrl)}"></video>
             <div class="backup-meta"><span>${escapeHtml(String(backup.durationSeconds))} 秒 · 连续未剪辑</span><span class="mono">sha256 ${escapeHtml(shortHash(backup.sha256))}</span><a href="${escapeHtml(backup.sidecarUrl)}">校验 sidecar</a></div>`
          : `<div class="empty-panel compact-empty"><div><strong>本机尚未安装预录文件</strong><p class="empty-copy">Runtime 只有在视频时长、SHA-256、run_id 与 sidecar 全部吻合时才会展示备份。</p></div></div>`}
      </section>`
    : "";
  app.innerHTML = shell(`<main class="page page-narrow">
    <div class="page-heading"><div><p class="eyebrow">Demo control</p><h1>${IS_RECORDED ? "已记录运行演示" : "离线结构演示"}</h1></div></div>
    ${truthNotice("Demo reset 只调用服务端空 body POST；成功前不会清除会话或跳转。", "Gateway reset 待执行")}
    <div class="demo-grid">
      <section class="surface" aria-labelledby="demo-flow-title">
        <div class="surface-header"><h2 id="demo-flow-title">单一旅程</h2><span class="tag">${EVIDENCE_CLASSIFICATION}</span></div>
        <ol class="demo-steps">
          <li><strong>需求卡</strong><span>${IS_RECORDED ? `附着固定 run_id ${escapeHtml(latestRunId || "未返回")}` : "由 Gateway 创建唯一 run_id"}</span></li>
          <li><strong>运行结构</strong><span>GET Run 读取状态与轮次</span></li>
          <li><strong>统一结果</strong><span>GET Result 读取 Manifest / Proof</span></li>
          <li><strong>${IS_RECORDED ? "断网回放" : "外部投影"}</strong><span>${IS_RECORDED ? "缓存同一份只读结果，不创建第二旅程" : "同一结果的只读视图"}</span></li>
        </ol>
      </section>
      <aside class="demo-control">
        <div><p class="eyebrow">Reset</p><h2 class="section-title">重建服务端演示状态</h2></div>
        <p class="quiet">请求不携带 body。服务端只有返回 healthy: true 后，页面才清理当前会话并回首页。</p>
        <button class="primary-button" id="demo-reset" type="button">重置 Demo</button>
        <span class="quiet mono" id="reset-state" role="status">状态：待重置</span>
        <div class="form-error" id="reset-error" role="alert"></div>
      </aside>
    </div>
    ${backupPanel}
    ${demoEvidencePanel(evidenceState)}
  </main>`, `Demo · ${MODE} reset`);
  const button = document.querySelector("#demo-reset");
  const state = document.querySelector("#reset-state");
  const error = document.querySelector("#reset-error");
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "正在重置…";
    state.textContent = "状态：正在请求 Gateway";
    error.textContent = "";
    try {
      const data = await apiJson("/api/forgeproof/demo/reset", { method: "POST" });
      if (!isRecord(data) || data.healthy !== true || typeof data.resetId !== "string" || !data.resetId) {
        throw new ApiRequestError("DEMO_RESET_FAILED");
      }
      clearRunSession();
      clearRecordedApiCache();
      showToast("服务端 Demo reset 已通过健康检查。");
      navigate("/");
    } catch (requestError) {
      const detail = friendlyError("reset", requestError);
      error.textContent = `${detail.message} [${detail.code}]`;
      state.textContent = "状态：服务端未确认重置";
    } finally {
      button.disabled = false;
      button.textContent = "重置 Demo";
    }
  });
  document.querySelector("#retry-demo-evidence")?.addEventListener("click", beginDemoLoad);
}

function clearRecordedApiCache() {
  const controller = globalThis.navigator?.serviceWorker?.controller;
  if (controller) controller.postMessage({ type: "CLEAR_RECORDED_API_CACHE" });
}

function renderNotFound() {
  app.innerHTML = shell(`<main class="page not-found"><div><p class="eyebrow">404</p><h1>未找到该视图</h1><p class="lede">返回 ForgeProof 的唯一需求入口。</p><p><a href="/" data-link>返回首页</a></p></div></main>`, "Route not found");
}

function showToast(message) {
  document.querySelector(".toast")?.remove();
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.textContent = message;
  document.body.append(toast);
  window.setTimeout(() => toast.remove(), 2400);
}

function render() {
  renderGeneration += 1;
  const route = routeFor(window.location.pathname);
  document.title = `ForgeProof · ${MODE}`;
  if (route.name === "home") renderHome();
  else if (route.name === "run") beginRunLoad(route.runId);
  else if (route.name === "result") beginResultLoad(route.runId);
  else if (route.name === "public") beginPublicResultLoad(route.slug);
  else if (route.name === "demo") beginDemoLoad();
  else renderNotFound();
  window.scrollTo({ top: 0, behavior: "auto" });
}

function navigate(path) {
  window.history.pushState({}, "", path);
  render();
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-link]");
  if (!link || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const url = new URL(link.href, window.location.href);
  if (url.origin !== window.location.origin) return;
  event.preventDefault();
  navigate(`${url.pathname}${url.search}${url.hash}`);
});

window.addEventListener("popstate", render);
applyRuntimeBanner();
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
}
render();
