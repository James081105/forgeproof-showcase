const MODE = "OFFLINE_FIXTURE";
const DEFAULT_RUN_ID = "run_fixture_shell_01";
const DEFAULT_SLUG = "fixture-proof-shell";
const STATES = [
  "PREFLIGHT",
  "INGEST",
  "DECOMPOSE",
  "BUILD",
  "RENDER",
  "VERIFY",
  "TRIAGE",
  "REPAIR",
  "REGRESSION",
  "CHECKPOINT",
  "ACCEPT",
  "ESCALATE",
];

const fixture = Object.freeze({
  mode: MODE,
  runId: DEFAULT_RUN_ID,
  slug: DEFAULT_SLUG,
  requirement: "做一个支持城市筛选和收藏的青年活动页",
  style: "明亮克制，像会长期使用的创造工具",
  sourceRevision: "a47168bf074e48964b9cf95065661c1385c4d5b4",
  completionRevision: null,
  bppRevision: "8e83fa9dda72b5a509b39457155eac45da4cebcb",
});

const app = document.querySelector("#app");

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeSegment(value, fallback) {
  try {
    const normalized = decodeURIComponent(value || "").trim();
    return /^[a-zA-Z0-9_-]{1,80}$/.test(normalized) ? normalized : fallback;
  } catch {
    return fallback;
  }
}

function codePointLength(value) {
  return Array.from(value).length;
}

function getActiveRunId() {
  return safeSegment(sessionStorage.getItem("forgeproof.fixture.runId"), DEFAULT_RUN_ID);
}

function rememberRun(requirement, style) {
  sessionStorage.setItem("forgeproof.fixture.runId", DEFAULT_RUN_ID);
  sessionStorage.setItem("forgeproof.fixture.requirement", requirement);
  sessionStorage.setItem("forgeproof.fixture.style", style);
  return DEFAULT_RUN_ID;
}

function getRequirement() {
  return sessionStorage.getItem("forgeproof.fixture.requirement") || fixture.requirement;
}

function getStyle() {
  return sessionStorage.getItem("forgeproof.fixture.style") || fixture.style;
}

function routeFor(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { name: "home" };
  if (path === "/demo") return { name: "demo" };

  const resultMatch = path.match(/^\/runs\/([^/]+)\/result$/);
  if (resultMatch) {
    return { name: "result", runId: safeSegment(resultMatch[1], DEFAULT_RUN_ID) };
  }

  const runMatch = path.match(/^\/runs\/([^/]+)$/);
  if (runMatch) {
    return { name: "run", runId: safeSegment(runMatch[1], DEFAULT_RUN_ID) };
  }

  const publicMatch = path.match(/^\/p\/([^/]+)$/);
  if (publicMatch) {
    return { name: "public", slug: safeSegment(publicMatch[1], DEFAULT_SLUG) };
  }

  return { name: "not-found" };
}

function header(context = "Phase A 集成基础版") {
  return `
    <header class="topbar">
      <a class="brand" href="/" data-link aria-label="ForgeProof 首页">
        <span class="brand-mark" aria-hidden="true">FP</span>
        <span>ForgeProof</span>
      </a>
      <span class="phase-label">${escapeHtml(context)}</span>
    </header>
  `;
}

function truthNotice(message = "当前仅有离线结构样例；真实完成 SHA、模型运行和比赛 Gate 尚未取得。") {
  return `
    <div class="notice" data-source-notice>
      <span><strong>事实边界：</strong>${escapeHtml(message)}</span>
      <span class="mono" data-api-state>本地 Fixture · 待同步</span>
    </div>
  `;
}

function shell(content, context) {
  return `<div class="shell">${header(context)}${content}</div>`;
}

function renderHome() {
  app.innerHTML = shell(
    `<main class="page">
      <div class="home-grid">
        <section class="hero-copy" aria-labelledby="home-title">
          <p class="eyebrow">验真进化场 · Phase A</p>
          <h1 id="home-title">ForgeProof</h1>
          <p class="lede">提交一张需求卡和一句风格描述。系统的目标是写、画、验、修，并把过程投影为同一份可核查结果。</p>

          <form class="request-form" id="request-form" novalidate>
            <div class="field">
              <div class="field-row">
                <label for="requirement">需求卡</label>
                <span class="char-count" id="requirement-count">0 / 100</span>
              </div>
              <textarea id="requirement" name="requirement" placeholder="不超过 100 字" required aria-describedby="requirement-help requirement-error"></textarea>
              <span class="field-help" id="requirement-help">创建前按 Unicode 字符计数，超限时不会生成 Run。</span>
            </div>

            <div class="field">
              <label for="style">风格描述</label>
              <input id="style" name="style" type="text" placeholder="例如：清晰、克制、适合长期使用" required />
            </div>

            <p class="form-error" id="requirement-error" role="alert"></p>
            <button class="primary-button" type="submit">开始进化</button>
            <div class="health-line" aria-label="服务状态">
              <span class="health-dot" aria-hidden="true"></span>
              <span data-api-state>本地 Fixture 可用 · Live Source 待接入</span>
            </div>
          </form>
        </section>

        <aside aria-label="证据链结构示意">
          <img class="proof-visual" src="/assets/proof-grid.svg" alt="需求、构建、验证、修复和 Proof 相连的 OFFLINE_FIXTURE 结构图" />
        </aside>
      </div>
    </main>`,
  );

  const form = document.querySelector("#request-form");
  const requirement = document.querySelector("#requirement");
  const count = document.querySelector("#requirement-count");
  const error = document.querySelector("#requirement-error");

  const updateCount = () => {
    const length = codePointLength(requirement.value);
    count.textContent = `${length} / 100`;
    requirement.setAttribute("aria-invalid", length > 100 ? "true" : "false");
    if (length <= 100) error.textContent = "";
  };

  requirement.addEventListener("input", updateCount);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const requirementValue = requirement.value.trim();
    const styleValue = form.elements.style.value.trim();
    const length = codePointLength(requirementValue);

    if (!requirementValue || !styleValue) {
      error.textContent = "请完整填写需求卡和风格描述。";
      return;
    }

    if (length > 100) {
      requirement.setAttribute("aria-invalid", "true");
      error.textContent = `需求卡当前为 ${length} 字，需缩减到 100 字以内。`;
      requirement.focus();
      return;
    }

    const runId = rememberRun(requirementValue, styleValue);
    navigate(`/runs/${runId}`);
  });

  probeApi("/");
}

function statusStrip(runId) {
  const cells = [
    ["run_id", runId],
    ["round", "结构槽位 0 / 3"],
    ["elapsed", "未采集"],
    ["cost", "未采集"],
    ["mode", MODE],
  ];

  return `<div class="status-strip" aria-label="运行状态">${cells
    .map(
      ([key, value]) => `<div class="status-cell"><span class="status-key">${escapeHtml(key)}</span><span class="status-value">${escapeHtml(value)}</span></div>`,
    )
    .join("")}</div>`;
}

function stateTrack() {
  return `<ol class="state-track" aria-label="目标控制器状态结构">${STATES.map(
    (state, index) => `<li class="state-item ${index === 0 ? "is-preview" : ""}">
      <span class="state-index">${String(index + 1).padStart(2, "0")}</span>
      <span class="state-name">${state}</span>
    </li>`,
  ).join("")}</ol>`;
}

function roundTimeline() {
  return `<div class="timeline" aria-label="Fixture 轮次结构">
    ${[1, 2, 3]
      .map(
        (round) => `<article class="timeline-card">
          <h3>Round ${round} · 结构槽位</h3>
          <ul class="slot-list">
            <li><span>Screenshot</span><span class="slot-state">待真实 Run</span></li>
            <li><span>Asset</span><span class="slot-state">待真实 Run</span></li>
            <li><span>Verify</span><span class="slot-state">UNPROVEN</span></li>
            <li><span>Repair</span><span class="slot-state">UNPROVEN</span></li>
          </ul>
        </article>`,
      )
      .join("")}
  </div>`;
}

function renderRun(runId) {
  app.innerHTML = shell(
    `<main class="page">
      <div class="page-heading">
        <div>
          <p class="eyebrow">Run workspace</p>
          <h1>运行结构</h1>
        </div>
        <div class="page-actions">
          <a class="secondary-button" href="/runs/${escapeHtml(runId)}/result" data-link>查看统一结果</a>
        </div>
      </div>
      ${truthNotice()}
      ${statusStrip(runId)}

      <div class="run-layout">
        <section class="surface" aria-labelledby="preview-title">
          <div class="surface-header">
            <h2 id="preview-title">当前成品</h2>
            <span class="tag">未执行</span>
          </div>
          <div class="preview-stage">
            <div class="preview-empty">
              <img src="/assets/proof-grid.svg" alt="ForgeProof 离线证据链结构示意" />
              <h2>等待 LiveEvoRunSource</h2>
              <p class="empty-copy">当前显示客户端布局和投影槽位。未调用模型、未渲染成品、未产生截图。</p>
            </div>
          </div>
        </section>

        <aside class="surface" aria-labelledby="states-title">
          <div class="surface-header">
            <h2 id="states-title">12 状态目标结构</h2>
            <span class="tag">UNPROVEN</span>
          </div>
          ${stateTrack()}
        </aside>
      </div>

      ${roundTimeline()}
      <p class="quiet">高亮仅表示结构入口，不代表状态已访问。原始日志将在真实事件源接入后按需展开。</p>
    </main>`,
    `Run · ${runId}`,
  );
  probeApi(`/runs/${runId}`);
}

const claims = [
  ["autonomous_loop", "三轮与轮间零人工事件尚无真实证据。"],
  ["multimodal_asset_repair", "截图多模态 Finding 与素材 replacement edge 尚无真实证据。"],
  ["interaction_code_repair", "Playwright trace、代码 diff 与回归尚无真实证据。"],
  ["long_run_stability", "60 分钟日志、checkpoint 与成本账本尚无真实证据。"],
];

function claimsGrid() {
  return `<div class="claims-grid">${claims
    .map(
      ([key, copy]) => `<article class="claim">
        <div class="claim-top"><span class="claim-key">${key}</span><span class="tag">UNPROVEN</span></div>
        <p>${copy}</p>
        <span class="mono quiet">evidenceRefs: []</span>
      </article>`,
    )
    .join("")}</div>`;
}

function resultSections(runId, readOnly = false) {
  const requirement = escapeHtml(getRequirement());
  const style = escapeHtml(getStyle());
  return `
    <div class="result-lead">
      <section class="empty-panel" aria-labelledby="final-product-title">
        <div>
          <p class="eyebrow">Final product</p>
          <h3 id="final-product-title">最终成品待真实 Run 生成</h3>
          <p class="empty-copy">不会使用占位页面冒充可操作成品。</p>
        </div>
      </section>
      <aside class="terminal-panel">
        <span class="terminal-state">UNPROVEN</span>
        <div>
          <p class="eyebrow">Proof status</p>
          <strong>未形成发布态结论</strong>
        </div>
        <p class="quiet">completionRevision 为 null；BPP Snapshot 待同步。</p>
        ${readOnly ? "" : `<a href="/p/${fixture.slug}" data-link>打开只读外部验证投影</a>`}
      </aside>
    </div>

    <section class="section-block">
      <div class="section-header"><h2>需求与版本</h2><span class="tag">FROZEN FIXTURE INPUT</span></div>
      <div class="section-content">
        <dl class="detail-grid">
          <div class="detail-row"><dt>需求卡</dt><dd>${requirement}</dd></div>
          <div class="detail-row"><dt>风格</dt><dd>${style}</dd></div>
          <div class="detail-row"><dt>run_id</dt><dd>${escapeHtml(runId)}</dd></div>
          <div class="detail-row"><dt>EvoForge development</dt><dd>${fixture.sourceRevision}</dd></div>
          <div class="detail-row"><dt>EvoForge completion</dt><dd>null · 待上游完成</dd></div>
          <div class="detail-row"><dt>chain head</dt><dd>未生成</dd></div>
        </dl>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header"><h2>三轮进化轨迹</h2><span class="tag">STRUCTURE ONLY</span></div>
      <div class="section-content">${roundTimeline()}</div>
    </section>

    <section class="section-block">
      <div class="section-header"><h2>素材重画</h2><span class="tag">UNPROVEN</span></div>
      <div class="section-content comparison-grid">
        <div class="comparison-slot"><div><strong>Before</strong><span class="quiet">未保存真实素材</span></div></div>
        <div class="comparison-slot"><div><strong>After</strong><span class="quiet">未保存 replacement edge</span></div></div>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header"><h2>交互修复与回归</h2><span class="tag">UNPROVEN</span></div>
      <div class="section-content metrics-grid">
        <article class="metric"><span class="eyebrow">Playwright trace</span><span class="metric-value">未采集</span><p>失败步骤与当前 build hash 待真实运行。</p></article>
        <article class="metric"><span class="eyebrow">Code repair</span><span class="metric-value">未采集</span><p>代码 diff、新 build hash 与回归 verdict 待真实运行。</p></article>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header"><h2>长程运行</h2><span class="tag">UNPROVEN</span></div>
      <div class="section-content metrics-grid">
        <article class="metric"><span class="eyebrow">Wall clock</span><span class="metric-value">未采集</span><p>没有 60 分钟真实运行日志或加速回放。</p></article>
        <article class="metric"><span class="eyebrow">Checkpoint / cost</span><span class="metric-value">未采集</span><p>没有原始时间、成本或恢复事件。</p></article>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header"><h2>核心 Claims</h2><span class="tag">0 RELEASE CLAIMS</span></div>
      <div class="section-content">${claimsGrid()}</div>
    </section>
  `;
}

function renderResult(runId) {
  app.innerHTML = shell(
    `<main class="page">
      <div class="page-heading">
        <div>
          <p class="eyebrow">Unified result</p>
          <h1>同一份结果</h1>
        </div>
        <div class="page-actions">
          <a class="secondary-button" href="/runs/${escapeHtml(runId)}" data-link>返回运行结构</a>
        </div>
      </div>
      ${truthNotice("该页只证明 Phase A Shell 的信息结构；没有发布态 Claim、真实三轮或长跑证据。")}
      <div class="section-stack">${resultSections(runId)}</div>
    </main>`,
    `Result · ${runId}`,
  );
  probeApi(`/runs/${runId}/result`);
}

function renderPublic(slug) {
  const runId = getActiveRunId();
  app.innerHTML = shell(
    `<main class="page">
      <div class="page-heading">
        <div>
          <p class="eyebrow">Public verification</p>
          <h1>外部验证投影</h1>
        </div>
      </div>
      ${truthNotice("这是只读 Fixture 投影，不是已发布 BPP Snapshot，也不代表评委复验已经发生。")}
      <div class="readonly-bar"><span class="lock-mark" aria-hidden="true">RO</span><span>只读视图 · slug: <span class="mono">${escapeHtml(slug)}</span> · 不提供原 Run 修改能力</span></div>
      <div class="section-stack">${resultSections(runId, true)}</div>
    </main>`,
    `Public proof · ${slug}`,
  );
  probeApi(`/p/${slug}`);
}

function renderDemo() {
  app.innerHTML = shell(
    `<main class="page page-narrow">
      <div class="page-heading">
        <div>
          <p class="eyebrow">Demo control</p>
          <h1>离线结构演示</h1>
        </div>
      </div>
      ${truthNotice("Phase A Demo 只重置并展示 Fixture 投影；不会模拟模型耗时、三轮结果或 105 秒真实回放。")}
      <div class="demo-grid">
        <section class="surface" aria-labelledby="demo-flow-title">
          <div class="surface-header"><h2 id="demo-flow-title">单一旅程</h2><span class="tag">OFFLINE_FIXTURE</span></div>
          <ol class="demo-steps">
            <li><strong>需求卡</strong><span>两个输入字段，共用一个 run_id</span></li>
            <li><strong>运行结构</strong><span>12 状态与三轮证据槽位</span></li>
            <li><strong>统一结果</strong><span>未证明项全部失败关闭</span></li>
            <li><strong>外部投影</strong><span>同一结果的只读视图</span></li>
          </ol>
        </section>
        <aside class="demo-control">
          <div>
            <p class="eyebrow">Reset</p>
            <h2 class="section-title">清理浏览器 Fixture 状态</h2>
          </div>
          <p class="quiet">重置只影响当前浏览器会话，不创建运行证据或远端对象。</p>
          <button class="primary-button" id="demo-reset" type="button">重置并打开演示</button>
          <span class="quiet mono" id="reset-state" role="status">状态：待重置</span>
        </aside>
      </div>
    </main>`,
    "Demo · Fixture reset",
  );

  document.querySelector("#demo-reset").addEventListener("click", () => {
    sessionStorage.removeItem("forgeproof.fixture.runId");
    sessionStorage.removeItem("forgeproof.fixture.requirement");
    sessionStorage.removeItem("forgeproof.fixture.style");
    rememberRun(fixture.requirement, fixture.style);
    document.querySelector("#reset-state").textContent = "状态：本地会话已重置";
    showToast("OFFLINE_FIXTURE 已重置，正在打开同一 Run 旅程。");
    window.setTimeout(() => navigate(`/runs/${DEFAULT_RUN_ID}`), 500);
  });
  probeApi("/demo");
}

function renderNotFound() {
  app.innerHTML = shell(
    `<main class="page not-found"><div><p class="eyebrow">404</p><h1>未找到该视图</h1><p class="lede">返回 ForgeProof 的唯一需求入口。</p><p><a href="/" data-link>返回首页</a></p></div></main>`,
    "Route not found",
  );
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

async function probeApi(path) {
  const nodes = document.querySelectorAll("[data-api-state]");
  if (!nodes.length) return;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 1800);
  try {
    const response = await fetch(`/api/forgeproof/view-model?path=${encodeURIComponent(path)}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("API_UNAVAILABLE");
    const payload = await response.json();
    if (payload?.mode !== MODE) throw new Error("PHASE_A_MODE_MISMATCH");
    nodes.forEach((node) => {
      node.textContent = "Fixture API 已连接 · 非 Live 数据";
    });
  } catch {
    nodes.forEach((node) => {
      node.textContent = "本地 Fixture · 待同步";
    });
  } finally {
    window.clearTimeout(timeout);
  }
}

function render() {
  const route = routeFor(window.location.pathname);
  document.title = `ForgeProof · ${MODE}`;

  if (route.name === "home") renderHome();
  else if (route.name === "run") renderRun(route.runId);
  else if (route.name === "result") renderResult(route.runId);
  else if (route.name === "public") renderPublic(route.slug);
  else if (route.name === "demo") renderDemo();
  else renderNotFound();

  window.scrollTo({ top: 0, behavior: "instant" });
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
render();
