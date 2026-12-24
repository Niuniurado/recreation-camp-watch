(() => {
  const STORAGE_GH_KEY = 'campwatch_gh_conn_v1';
  const STORAGE_CONFIG_KEY = 'campwatch_local_config_v1';
  const STORAGE_CUSTOM_CG_KEY = 'campwatch_custom_cgs_v1';

  // Verified Recreation.gov campground IDs for Yosemite National Park
  const PRESET_CAMPGROUNDS = [
    { id: '232447', name: 'Upper Pines Campground', area: '优胜美地山谷 · Yosemite Valley', note: '最大最热门，全年部分开放' },
    { id: '232450', name: 'Lower Pines Campground', area: '优胜美地山谷 · Yosemite Valley', note: '靠近 Curry Village，风景极佳' },
    { id: '232449', name: 'North Pines Campground', area: '优胜美地山谷 · Yosemite Valley', note: '2027 年先抽签后放余位' },
    { id: '10004152', name: 'Camp 4', area: '优胜美地山谷 · Walk-in', note: '仅帐篷，按人头共享营位，提前7天放票' },
    { id: '232448', name: 'Tuolumne Meadows Campground', area: 'Tioga Road · 高山草甸', note: '季节性开放，2027 年无 RV 排污/加水站' },
    { id: '232452', name: 'Crane Flat Campground', area: 'Big Oak Flat / Tioga', note: '翻新后环境好，距山谷约 30 分钟' },
    { id: '232451', name: 'Hodgdon Meadow Campground', area: 'Big Oak Flat 入口附近', note: '相对好订一些，距山谷约 45 分钟' },
    { id: '232446', name: 'Wawona Campground', area: '南门 · Mariposa Grove', note: '靠近红杉林与南门' },
    { id: '232453', name: 'Bridalveil Creek Campground', area: 'Glacier Point Road', note: '夏季开放，环境安静' },
    { id: '10083567', name: 'White Wolf Campground', area: 'Tioga Road', note: '注意：2026–2027 季因排污改造关闭' },
  ];

  const WEEKDAYS = [
    { idx: 0, label: '周一' },
    { idx: 1, label: '周二' },
    { idx: 2, label: '周三' },
    { idx: 3, label: '周四' },
    { idx: 4, label: '周五' },
    { idx: 5, label: '周六' },
    { idx: 6, label: '周日' },
  ];

  const DEFAULT_CONFIG = {
    version: 1,
    timezone: 'America/Los_Angeles',
    cooldown_minutes: 180,
    max_matches_per_email: 25,
    watches: [
      {
        id: 'yosemite-valley-default',
        name: '优胜美地山谷 · 任意周末2晚',
        enabled: false,
        campgrounds: [
          { id: '232447', name: 'Upper Pines Campground' },
          { id: '232450', name: 'Lower Pines Campground' },
          { id: '232449', name: 'North Pines Campground' },
        ],
        start_date: '2027-06-01',
        end_date: '2027-08-31',
        nights: 2,
        checkin_days: [4, 5],
        equipment: 'any',
        exclude_accessible: false,
        exclude_group: true,
        exclude_walkup: true,
        exclude_management: true,
        loops: [],
        specific_sites: [],
        specific_campsite_ids: [],
      },
    ],
  };

  let state = {
    gh: loadGhConnection(),
    config: structuredClone(DEFAULT_CONFIG),
    savedSnapshot: '',
    configSha: null,
    lastRun: null,
    customCampgrounds: loadJsonStorage(STORAGE_CUSTOM_CG_KEY, []),
    openAdvanced: {},
    pickerWatchId: null,
  };

  // --- Utilities ---
  function loadJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore quota errors
    }
  }

  function detectRepoFromLocation() {
    const host = window.location.hostname || '';
    const pathParts = (window.location.pathname || '').split('/').filter(Boolean);
    if (host.endsWith('.github.io')) {
      const owner = host.slice(0, -'.github.io'.length);
      const repo = pathParts[0] || `${owner}.github.io`;
      return { owner, repo, branch: 'main' };
    }
    return { owner: '', repo: '', branch: 'main' };
  }

  function loadGhConnection() {
    const saved = loadJsonStorage(STORAGE_GH_KEY, null);
    if (saved && saved.owner && saved.repo && saved.token) return saved;
    const detected = detectRepoFromLocation();
    return { owner: detected.owner, repo: detected.repo, branch: detected.branch, token: '' };
  }

  function isConnected() {
    return Boolean(state.gh.owner && state.gh.repo && state.gh.token);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseCampgroundId(raw) {
    const text = String(raw || '').trim();
    if (/^\d+$/.test(text)) return text;
    const m = text.match(/\/camping\/campgrounds\/(\d+)/);
    return m ? m[1] : null;
  }

  function formatDateInput(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDays(date, days) {
    const copy = new Date(date.getTime());
    copy.setDate(copy.getDate() + days);
    return copy;
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const clean = b64.replace(/\s+/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  let toastTimer = null;
  function showToast(msg, type = '') {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = `toast show ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 2800);
  }

  function allKnownCampgrounds() {
    const map = new Map();
    PRESET_CAMPGROUNDS.forEach((c) => map.set(c.id, c));
    state.customCampgrounds.forEach((c) => {
      if (!map.has(c.id)) map.set(c.id, { ...c, area: c.area || '自定义营地' });
    });
    (state.config.watches || []).forEach((w) => {
      (w.campgrounds || []).forEach((c) => {
        if (!map.has(String(c.id))) {
          map.set(String(c.id), { id: String(c.id), name: c.name || `Campground ${c.id}`, area: '自定义营地' });
        }
      });
    });
    return Array.from(map.values());
  }

  function normalizeConfig(raw) {
    const cfg = raw && typeof raw === 'object' ? raw : structuredClone(DEFAULT_CONFIG);
    cfg.version = 1;
    cfg.timezone = cfg.timezone || 'America/Los_Angeles';
    cfg.cooldown_minutes = Number(cfg.cooldown_minutes) || 180;
    cfg.max_matches_per_email = Number(cfg.max_matches_per_email) || 25;
    cfg.watches = Array.isArray(cfg.watches) ? cfg.watches.map((w, idx) => ({
      id: w.id || `watch-${Date.now()}-${idx}`,
      name: w.name || `监控任务 ${idx + 1}`,
      enabled: Boolean(w.enabled),
      campgrounds: Array.isArray(w.campgrounds) ? w.campgrounds.map((c) => ({
        id: String(c.id),
        name: c.name || `Campground ${c.id}`,
      })) : [],
      start_date: w.start_date || formatDateInput(new Date()),
      end_date: w.end_date || formatDateInput(addDays(new Date(), 60)),
      nights: Math.max(1, Number(w.nights) || 1),
      checkin_days: Array.isArray(w.checkin_days) ? w.checkin_days.map(Number) : [],
      equipment: w.equipment || 'any',
      exclude_accessible: Boolean(w.exclude_accessible),
      exclude_group: w.exclude_group !== false,
      exclude_walkup: w.exclude_walkup !== false,
      exclude_management: w.exclude_management !== false,
      loops: Array.isArray(w.loops) ? w.loops : [],
      specific_sites: Array.isArray(w.specific_sites) ? w.specific_sites : [],
      specific_campsite_ids: Array.isArray(w.specific_campsite_ids) ? w.specific_campsite_ids : [],
    })) : [];
    return cfg;
  }

  function isDirty() {
    return JSON.stringify(state.config) !== state.savedSnapshot;
  }

  function updateSaveBar() {
    const bar = document.getElementById('saveBar');
    const text = document.getElementById('saveBarText');
    const saveBtn = document.getElementById('saveBtn');
    const dirty = isDirty();
    bar.classList.toggle('visible', dirty);
    if (isConnected()) {
      text.textContent = '有未保存的改动（点击同步到 GitHub 后台）';
      saveBtn.textContent = '保存到 GitHub';
    } else {
      text.textContent = '有未保存的改动（保存在当前浏览器）';
      saveBtn.textContent = '保存到本地';
    }
  }

  // --- GitHub API ---
  async function ghRequest(path, options = {}) {
    const url = `https://api.github.com${path}`;
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${state.gh.token}`,
      ...(options.headers || {}),
    };
    const resp = await fetch(url, { ...options, headers });
    if (!resp.ok) {
      let detail = '';
      try {
        const data = await resp.json();
        detail = data.message || '';
      } catch {
        // ignore
      }
      throw new Error(`GitHub API (${resp.status}): ${detail || resp.statusText}`);
    }
    if (resp.status === 204) return null;
    return resp.json();
  }

  async function pullFromGitHub() {
    if (!isConnected()) return;
    const { owner, repo, branch } = state.gh;
    const cfgResp = await ghRequest(`/repos/${owner}/${repo}/contents/config.json?ref=${encodeURIComponent(branch)}`);
    state.configSha = cfgResp.sha;
    state.config = normalizeConfig(JSON.parse(base64ToUtf8(cfgResp.content)));
    state.savedSnapshot = JSON.stringify(state.config);
    saveJsonStorage(STORAGE_CONFIG_KEY, state.config);

    try {
      const statusResp = await ghRequest(`/repos/${owner}/${repo}/contents/state/last_run.json?ref=${encodeURIComponent(branch)}`);
      state.lastRun = JSON.parse(base64ToUtf8(statusResp.content));
    } catch {
      state.lastRun = null;
    }
  }

  async function pushToGitHub() {
    const { owner, repo, branch } = state.gh;
    if (!state.configSha) {
      try {
        const existing = await ghRequest(`/repos/${owner}/${repo}/contents/config.json?ref=${encodeURIComponent(branch)}`);
        state.configSha = existing.sha;
      } catch {
        state.configSha = null;
      }
    }
    const content = utf8ToBase64(`${JSON.stringify(state.config, null, 2)}\n`);
    const body = {
      message: 'chore: update watch config via CampWatch panel',
      content,
      branch,
    };
    if (state.configSha) body.sha = state.configSha;
    const res = await ghRequest(`/repos/${owner}/${repo}/contents/config.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    state.configSha = res.content.sha;
    state.savedSnapshot = JSON.stringify(state.config);
    saveJsonStorage(STORAGE_CONFIG_KEY, state.config);
  }

  async function triggerWorkflow(inputs = {}) {
    if (!isConnected()) {
      openConnectModal();
      showToast('请先连接 GitHub 仓库', 'error');
      return;
    }
    const { owner, repo, branch } = state.gh;
    await ghRequest(`/repos/${owner}/${repo}/actions/workflows/monitor.yml/dispatches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: branch, inputs }),
    });
  }

  // --- Rendering ---
  function renderHeaderAndBanner() {
    const btn = document.getElementById('connectBtn');
    const txt = document.getElementById('connectBtnText');
    const banner = document.getElementById('syncBanner');

    if (isConnected()) {
      btn.classList.add('connected');
      txt.textContent = state.gh.repo;
      banner.classList.remove('notice');
      const runInfo = state.lastRun
        ? `上次检查：${state.lastRun.checked_at_label} · 扫描 ${state.lastRun.checked_campgrounds} 个营地 · 命中 ${state.lastRun.total_matches} 个`
        : '已连接仓库，保存配置后 GitHub Actions 会按新条件自动扫描。';
      banner.innerHTML = `
        <div class="status-banner-main">
          <strong>已连接 ${escapeHtml(state.gh.owner)}/${escapeHtml(state.gh.repo)}</strong>
          <span class="status-meta">${escapeHtml(runInfo)}</span>
        </div>
        <button class="btn btn-secondary btn-sm" type="button" data-action="run-now">立即扫描</button>
      `;
      banner.querySelector('[data-action="run-now"]').addEventListener('click', handleRunNow);
    } else {
      btn.classList.remove('connected');
      txt.textContent = '连接 GitHub';
      banner.classList.add('notice');
      banner.innerHTML = `
        <div class="status-banner-main">
          <strong>当前为本地预览模式</strong>
          <span class="status-meta">连接你的 GitHub 仓库后，点保存就能直接同步到后台定时监控（手机上也像 App 一样方便）。</span>
        </div>
        <button id="bannerConnectBtnInner" class="btn btn-secondary btn-sm" type="button">立即连接</button>
      `;
      banner.querySelector('#bannerConnectBtnInner').addEventListener('click', openConnectModal);
    }
  }

  function renderWatches() {
    const container = document.getElementById('watchList');
    if (!state.config.watches.length) {
      container.innerHTML = `
        <div class="card empty-state">
          还没有监控任务，点击右上角「+ 新建任务」开始吧。
        </div>`;
      return;
    }

    container.innerHTML = state.config.watches.map((w) => {
      const advOpen = Boolean(state.openAdvanced[w.id]);
      const hasSpecificSites = (w.specific_sites && w.specific_sites.length) || (w.specific_campsite_ids && w.specific_campsite_ids.length);
      const modeBadge = hasSpecificSites
        ? '已限定特定营位号'
        : '默认：监控整个营地';

      const cgChips = w.campgrounds.length
        ? w.campgrounds.map((c) => `
            <span class="chip chip-tag">
              ${escapeHtml(c.name)}
              <button type="button" class="chip-remove" data-action="remove-cg" data-watch="${escapeHtml(w.id)}" data-cg="${escapeHtml(c.id)}" aria-label="移除 ${escapeHtml(c.name)}">×</button>
            </span>`).join('')
        : `<span class="helper-text" style="margin:0;">尚未选择营地，点击右侧按钮添加。</span>`;

      const checkinAll = !w.checkin_days || w.checkin_days.length === 0;
      const isWeekend = w.checkin_days && w.checkin_days.length === 2 && w.checkin_days.includes(4) && w.checkin_days.includes(5);

      return `
        <article class="card watch-card ${w.enabled ? '' : 'disabled'}" data-watch-id="${escapeHtml(w.id)}">
          <div class="watch-card-header">
            <input class="watch-name-input" type="text" value="${escapeHtml(w.name)}" data-field="name" aria-label="任务名称">
            <label class="switch" title="${w.enabled ? '关闭此监控' : '启用此监控'}">
              <input type="checkbox" ${w.enabled ? 'checked' : ''} data-field="enabled">
              <span class="switch-slider"></span>
            </label>
          </div>

          <div class="field">
            <div class="field-label">
              <span>目标营地（${w.campgrounds.length} 个）</span>
              <span class="mode-badge">${escapeHtml(modeBadge)}</span>
            </div>
            <div class="chip-row" style="align-items:center;">
              ${cgChips}
              <button type="button" class="btn btn-secondary btn-sm" data-action="open-picker" data-watch="${escapeHtml(w.id)}">+ 选择/添加营地</button>
            </div>
          </div>

          <div class="field">
            <div class="grid-date-nights">
              <div>
                <label class="field-label">最早入住日</label>
                <input class="input" type="date" value="${escapeHtml(w.start_date)}" data-field="start_date">
              </div>
              <div>
                <label class="field-label">最晚离营日</label>
                <input class="input" type="date" value="${escapeHtml(w.end_date)}" data-field="end_date">
              </div>
              <div class="nights-field">
                <label class="field-label">连住几晚</label>
                <div class="stepper">
                  <button type="button" data-action="nights-dec" data-watch="${escapeHtml(w.id)}" aria-label="减少晚数">−</button>
                  <span>${w.nights} 晚</span>
                  <button type="button" data-action="nights-inc" data-watch="${escapeHtml(w.id)}" aria-label="增加晚数">+</button>
                </div>
              </div>
            </div>
            <div class="quick-pills">
              <button type="button" class="quick-pill" data-action="preset-range" data-preset="30d" data-watch="${escapeHtml(w.id)}">未来 30 天</button>
              <button type="button" class="quick-pill" data-action="preset-range" data-preset="90d" data-watch="${escapeHtml(w.id)}">未来 90 天</button>
              <button type="button" class="quick-pill" data-action="preset-range" data-preset="summer" data-watch="${escapeHtml(w.id)}">下一个夏季 (6–8月)</button>
            </div>
          </div>

          <div class="field">
            <div class="field-label">入住星期</div>
            <div class="chip-row">
              <button type="button" class="chip ${checkinAll ? 'selected' : ''}" data-action="checkin-preset" data-preset="any" data-watch="${escapeHtml(w.id)}">任意一天</button>
              <button type="button" class="chip ${isWeekend ? 'selected' : ''}" data-action="checkin-preset" data-preset="weekend" data-watch="${escapeHtml(w.id)}">仅周五/周六</button>
              ${WEEKDAYS.map((d) => {
                const selected = !checkinAll && w.checkin_days.includes(d.idx);
                return `<button type="button" class="chip ${selected ? 'selected' : ''}" data-action="checkin-day" data-day="${d.idx}" data-watch="${escapeHtml(w.id)}">${d.label}</button>`;
              }).join('')}
            </div>
          </div>

          <button type="button" class="advanced-toggle" data-action="toggle-adv" data-watch="${escapeHtml(w.id)}">
            ${advOpen ? '▾' : '▸'} 高级筛选（可选：帐篷/RV、指定特定营位号）
          </button>

          <div class="advanced-body ${advOpen ? 'open' : ''}">
            <div class="field">
              <label class="field-label">装备 / 营位类型</label>
              <select class="select" data-field="equipment">
                <option value="any" ${w.equipment === 'any' ? 'selected' : ''}>不限类型（推荐）</option>
                <option value="tent" ${w.equipment === 'tent' ? 'selected' : ''}>可搭帐篷（含 Standard / Tent）</option>
                <option value="tent_only" ${w.equipment === 'tent_only' ? 'selected' : ''}>仅 Tent Only / Walk-to</option>
                <option value="rv" ${w.equipment === 'rv' ? 'selected' : ''}>可停房车 RV（排除纯帐篷）</option>
                <option value="rv_hookups" ${w.equipment === 'rv_hookups' ? 'selected' : ''}>带电/水电桩 RV</option>
              </select>
            </div>
            <div class="field">
              <div class="checkbox-row">
                <label><input type="checkbox" data-field="exclude_group" ${w.exclude_group ? 'checked' : ''}> 排除团体营位</label>
                <label><input type="checkbox" data-field="exclude_walkup" ${w.exclude_walkup ? 'checked' : ''}> 排除现场先到先得</label>
                <label><input type="checkbox" data-field="exclude_accessible" ${w.exclude_accessible ? 'checked' : ''}> 排除无障碍营位</label>
              </div>
            </div>
            <div class="field">
              <label class="field-label">指定特定 Loop（选填，逗号分隔）</label>
              <input class="input" type="text" data-field="loops" value="${escapeHtml((w.loops || []).join(', '))}" placeholder="留空表示全部 Loop，例如 Loop 1, Loop 2">
            </div>
            <div class="field">
              <label class="field-label">指定特定营位号（选填，留空 = 监控整个营地）</label>
              <input class="input" type="text" data-field="specific_sites" value="${escapeHtml((w.specific_sites || []).join(', '))}" placeholder="留空即可；如需死盯特定号可填：042, 056">
              <p class="helper-text">只要留空，程序会自动扫整个营地，并在发给你的邮件里精确附带放出那个营位的直达链接。</p>
            </div>
          </div>

          <div class="card-footer">
            <span class="helper-text" style="margin:0;">${w.enabled ? '已启用 · 会随 GitHub Actions 自动检查' : '已暂停 · 打开右上角开关即可启用'}</span>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete-watch" data-watch="${escapeHtml(w.id)}">删除任务</button>
          </div>
        </article>
      `;
    }).join('');

    bindWatchEvents();
  }

  function renderCampgroundLibrary() {
    const grid = document.getElementById('campgroundGrid');
    const cgs = allKnownCampgrounds();
    grid.innerHTML = cgs.map((c) => {
      const url = `https://www.recreation.gov/camping/campgrounds/${encodeURIComponent(c.id)}`;
      return `
        <div class="cg-card">
          <div>
            <h3>${escapeHtml(c.name)}</h3>
            <div class="cg-area">${escapeHtml(c.area || 'Recreation.gov')} · <span class="mono">#${escapeHtml(c.id)}</span></div>
            ${c.note ? `<div class="cg-note">${escapeHtml(c.note)}</div>` : ''}
          </div>
          <div class="cg-actions">
            <a class="cg-link" href="${url}" target="_blank" rel="noopener noreferrer">官网查看 ↗</a>
            <button type="button" class="btn btn-secondary btn-sm" data-action="quick-add-cg" data-cg-id="${escapeHtml(c.id)}" data-cg-name="${escapeHtml(c.name)}">+ 加入监控</button>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('[data-action="quick-add-cg"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.cgId;
        const name = btn.dataset.cgName;
        if (!state.config.watches.length) {
          state.config.watches.push(createBlankWatch([{ id, name }], name));
        } else {
          const target = state.config.watches[0];
          if (target.campgrounds.some((x) => x.id === id)) {
            showToast(`「${name}」已在第一个任务中`);
            return;
          }
          target.campgrounds.push({ id, name });
        }
        onConfigMutated();
        showToast(`已将「${name}」加入监控任务`, 'success');
      });
    });
  }

  function renderStatusTab() {
    document.getElementById('cooldownInput').value = state.config.cooldown_minutes;
    document.getElementById('maxEmailInput').value = state.config.max_matches_per_email;
    document.getElementById('timezoneSelect').value = state.config.timezone;

    const timeEl = document.getElementById('lastRunTime');
    const statsEl = document.getElementById('lastRunStats');
    const matchesEl = document.getElementById('recentMatchesBox');

    if (!state.lastRun) {
      timeEl.textContent = isConnected() ? '仓库中暂无运行记录，点右侧「立即扫描一次」试试。' : '连接 GitHub 仓库后可查看后台实时运行状态。';
      statsEl.innerHTML = '';
      matchesEl.innerHTML = '';
      return;
    }

    const r = state.lastRun;
    timeEl.textContent = `最近检查：${r.checked_at_label || r.checked_at_utc}`;
    statsEl.innerHTML = `
      <div style="background:var(--bg);padding:12px 14px;border-radius:12px;border:1px solid var(--border);">
        <div style="font-size:12px;color:var(--text-muted);">活跃任务 / 营地</div>
        <div style="font-size:20px;font-weight:700;margin-top:2px;">${r.active_watches} / ${r.checked_campgrounds}</div>
      </div>
      <div style="background:var(--bg);padding:12px 14px;border-radius:12px;border:1px solid var(--border);">
        <div style="font-size:12px;color:var(--text-muted);">当前命中 / 新发邮件</div>
        <div style="font-size:20px;font-weight:700;margin-top:2px;color:${r.total_matches > 0 ? 'var(--pine)' : 'inherit'};">${r.total_matches} / ${r.email_sent ? '已发信' : '无新通知'}</div>
      </div>
    `;

    const parts = [];
    if (Array.isArray(r.errors) && r.errors.length) {
      parts.push(`<div class="cg-note" style="margin-bottom:12px;">最近异常：${escapeHtml(r.errors.join('；'))}</div>`);
    }
    if (Array.isArray(r.recent_matches) && r.recent_matches.length) {
      parts.push(
        r.recent_matches.map((m) => `
          <div class="match-item">
            <div class="match-info">
              <div class="match-title">${escapeHtml(m.campground_name)} · 营位 #${escapeHtml(m.site)}</div>
              <div class="match-meta">${escapeHtml(m.check_in)} → ${escapeHtml(m.check_out)} (${m.nights}晚) · ${escapeHtml(m.campsite_type || '')}</div>
            </div>
            <a class="btn btn-primary btn-sm" href="${escapeHtml(m.site_url)}" target="_blank" rel="noopener noreferrer">直达营位 →</a>
          </div>
        `).join('')
      );
    } else {
      parts.push(`<div class="empty-state" style="padding:16px 0;">最近一次扫描暂未发现符合条件的空位。</div>`);
    }
    matchesEl.innerHTML = parts.join('');
  }

  function renderAll() {
    renderHeaderAndBanner();
    renderWatches();
    renderCampgroundLibrary();
    renderStatusTab();
    updateSaveBar();
  }

  function onConfigMutated() {
    updateSaveBar();
    renderWatches();
    renderHeaderAndBanner();
  }

  function getWatch(id) {
    return state.config.watches.find((w) => w.id === id);
  }

  function createBlankWatch(campgrounds = [], customName = '') {
    const start = addDays(new Date(), 30);
    const end = addDays(new Date(), 90);
    return {
      id: `watch-${Date.now()}`,
      name: customName || '新营地监控任务',
      enabled: true,
      campgrounds,
      start_date: formatDateInput(start),
      end_date: formatDateInput(end),
      nights: 2,
      checkin_days: [],
      equipment: 'any',
      exclude_accessible: false,
      exclude_group: true,
      exclude_walkup: true,
      exclude_management: true,
      loops: [],
      specific_sites: [],
      specific_campsite_ids: [],
    };
  }

  function bindWatchEvents() {
    document.querySelectorAll('.watch-card').forEach((card) => {
      const watchId = card.dataset.watchId;
      const w = getWatch(watchId);
      if (!w) return;

      card.querySelector('[data-field="name"]').addEventListener('change', (e) => {
        w.name = e.target.value.trim() || '未命名任务';
        updateSaveBar();
      });

      card.querySelector('[data-field="enabled"]').addEventListener('change', (e) => {
        w.enabled = e.target.checked;
        onConfigMutated();
      });

      card.querySelector('[data-field="start_date"]').addEventListener('change', (e) => {
        w.start_date = e.target.value;
        if (w.end_date && w.end_date < w.start_date) w.end_date = w.start_date;
        onConfigMutated();
      });

      card.querySelector('[data-field="end_date"]').addEventListener('change', (e) => {
        w.end_date = e.target.value;
        onConfigMutated();
      });

      card.querySelector('[data-field="equipment"]').addEventListener('change', (e) => {
        w.equipment = e.target.value;
        updateSaveBar();
      });

      ['exclude_group', 'exclude_walkup', 'exclude_accessible'].forEach((f) => {
        card.querySelector(`[data-field="${f}"]`).addEventListener('change', (e) => {
          w[f] = e.target.checked;
          updateSaveBar();
        });
      });

      card.querySelector('[data-field="loops"]').addEventListener('change', (e) => {
        w.loops = e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        updateSaveBar();
      });

      card.querySelector('[data-field="specific_sites"]').addEventListener('change', (e) => {
        w.specific_sites = e.target.value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="nights-inc"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        w.nights = Math.min(14, w.nights + 1);
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="nights-dec"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        w.nights = Math.max(1, w.nights - 1);
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="preset-range"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        const now = new Date();
        if (btn.dataset.preset === '30d') {
          w.start_date = formatDateInput(now);
          w.end_date = formatDateInput(addDays(now, 30));
        } else if (btn.dataset.preset === '90d') {
          w.start_date = formatDateInput(now);
          w.end_date = formatDateInput(addDays(now, 90));
        } else if (btn.dataset.preset === 'summer') {
          const year = now.getMonth() >= 8 ? now.getFullYear() + 1 : now.getFullYear();
          w.start_date = `${year}-06-01`;
          w.end_date = `${year}-08-31`;
        }
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="checkin-preset"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        w.checkin_days = btn.dataset.preset === 'weekend' ? [4, 5] : [];
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="checkin-day"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        const day = Number(btn.dataset.day);
        const set = new Set(w.checkin_days || []);
        if (set.has(day)) set.delete(day);
        else set.add(day);
        w.checkin_days = Array.from(set).sort((a, b) => a - b);
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="toggle-adv"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.watch;
        state.openAdvanced[id] = !state.openAdvanced[id];
        renderWatches();
      });
    });

    document.querySelectorAll('[data-action="remove-cg"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        w.campgrounds = w.campgrounds.filter((c) => c.id !== btn.dataset.cg);
        onConfigMutated();
      });
    });

    document.querySelectorAll('[data-action="open-picker"]').forEach((btn) => {
      btn.addEventListener('click', () => openPickerModal(btn.dataset.watch));
    });

    document.querySelectorAll('[data-action="delete-watch"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = getWatch(btn.dataset.watch);
        if (!w) return;
        if (!confirm(`确定删除任务「${w.name}」吗？`)) return;
        state.config.watches = state.config.watches.filter((x) => x.id !== w.id);
        onConfigMutated();
      });
    });
  }

  // --- Modals ---
  function openConnectModal() {
    document.getElementById('ghOwnerInput').value = state.gh.owner || '';
    document.getElementById('ghRepoInput').value = state.gh.repo || '';
    document.getElementById('ghBranchInput').value = state.gh.branch || 'main';
    document.getElementById('ghTokenInput').value = state.gh.token || '';
    document.getElementById('disconnectGhBtn').style.display = isConnected() ? 'inline-flex' : 'none';
    document.getElementById('connectModal').classList.add('open');
  }

  function closeConnectModal() {
    document.getElementById('connectModal').classList.remove('open');
  }

  function openPickerModal(watchId) {
    state.pickerWatchId = watchId;
    renderPickerList();
    document.getElementById('pickerModal').classList.add('open');
  }

  function renderPickerList() {
    const w = getWatch(state.pickerWatchId);
    if (!w) return;
    const selectedIds = new Set(w.campgrounds.map((c) => c.id));
    const list = document.getElementById('pickerList');
    list.innerHTML = allKnownCampgrounds().map((c) => {
      const checked = selectedIds.has(c.id);
      return `
        <label class="picker-item ${checked ? 'selected' : ''}">
          <input type="checkbox" ${checked ? 'checked' : ''} data-cg-id="${escapeHtml(c.id)}" data-cg-name="${escapeHtml(c.name)}">
          <div class="picker-meta">
            <strong>${escapeHtml(c.name)}</strong>
            <span>${escapeHtml(c.area || 'Recreation.gov')} · #${escapeHtml(c.id)}</span>
          </div>
        </label>
      `;
    }).join('');

    list.querySelectorAll('input[type="checkbox"]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.cgId;
        const name = chk.dataset.cgName;
        if (chk.checked) {
          if (!w.campgrounds.some((x) => x.id === id)) w.campgrounds.push({ id, name });
        } else {
          w.campgrounds = w.campgrounds.filter((x) => x.id !== id);
        }
        chk.closest('.picker-item').classList.toggle('selected', chk.checked);
        onConfigMutated();
      });
    });
  }

  // --- Handlers ---
  async function handleSave() {
    const saveBtn = document.getElementById('saveBtn');
    saveBtn.disabled = true;
    try {
      if (isConnected()) {
        await pushToGitHub();
        showToast('已保存到 GitHub，后台会自动按新配置监控', 'success');
      } else {
        state.savedSnapshot = JSON.stringify(state.config);
        saveJsonStorage(STORAGE_CONFIG_KEY, state.config);
        showToast('已保存到本地浏览器', 'success');
      }
      updateSaveBar();
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'error');
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function handleRunNow() {
    try {
      await triggerWorkflow({ test_email: 'false' });
      showToast('已触发后台扫描，约 30 秒后刷新状态查看', 'success');
    } catch (err) {
      showToast(`触发失败：${err.message}`, 'error');
    }
  }

  async function handleTestEmail() {
    try {
      await triggerWorkflow({ test_email: 'true' });
      showToast('已发送测试邮件任务，请稍候查收邮箱', 'success');
    } catch (err) {
      showToast(`触发失败：${err.message}`, 'error');
    }
  }

  function addCustomCampground(rawInput, rawName) {
    const id = parseCampgroundId(rawInput);
    if (!id) {
      showToast('请输入有效的 Recreation.gov 营地链接或纯数字 ID', 'error');
      return null;
    }
    const name = String(rawName || '').trim() || `Campground #${id}`;
    const existing = state.customCampgrounds.find((c) => c.id === id);
    if (!existing) {
      state.customCampgrounds.push({ id, name, area: '自定义营地' });
      saveJsonStorage(STORAGE_CUSTOM_CG_KEY, state.customCampgrounds);
    }
    return { id, name: existing ? existing.name : name };
  }

  // --- Wire global events ---
  function initEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
        if (btn.dataset.tab === 'status') renderStatusTab();
      });
    });

    document.getElementById('connectBtn').addEventListener('click', openConnectModal);
    document.getElementById('cancelConnectBtn').addEventListener('click', closeConnectModal);

    document.getElementById('disconnectGhBtn').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_GH_KEY);
      const detected = detectRepoFromLocation();
      state.gh = { ...detected, token: '' };
      state.configSha = null;
      closeConnectModal();
      renderAll();
      showToast('已断开 GitHub 连接');
    });

    document.getElementById('saveConnectBtn').addEventListener('click', async () => {
      const owner = document.getElementById('ghOwnerInput').value.trim();
      const repo = document.getElementById('ghRepoInput').value.trim();
      const branch = document.getElementById('ghBranchInput').value.trim() || 'main';
      const token = document.getElementById('ghTokenInput').value.trim();
      if (!owner || !repo || !token) {
        showToast('请完整填写用户名、仓库名和 Token', 'error');
        return;
      }
      state.gh = { owner, repo, branch, token };
      saveJsonStorage(STORAGE_GH_KEY, state.gh);
      const btn = document.getElementById('saveConnectBtn');
      btn.disabled = true;
      try {
        await pullFromGitHub();
        closeConnectModal();
        renderAll();
        showToast('连接成功，已同步最新配置', 'success');
      } catch (err) {
        showToast(`连接失败：${err.message}`, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('addWatchBtn').addEventListener('click', () => {
      const w = createBlankWatch([
        { id: '232447', name: 'Upper Pines Campground' },
      ], '优胜美地新任务');
      state.config.watches.unshift(w);
      onConfigMutated();
      showToast('已新建任务，别忘了点底部保存', 'success');
    });

    document.getElementById('addCustomCgBtn').addEventListener('click', () => {
      const input = document.getElementById('customCgInput');
      const nameInput = document.getElementById('customCgName');
      const added = addCustomCampground(input.value, nameInput.value);
      if (!added) return;
      input.value = '';
      nameInput.value = '';
      renderCampgroundLibrary();
      showToast(`已添加「${added.name}」到营地库`, 'success');
    });

    document.getElementById('pickerAddCustomBtn').addEventListener('click', () => {
      const input = document.getElementById('pickerCustomInput');
      const added = addCustomCampground(input.value, '');
      if (!added) return;
      input.value = '';
      const w = getWatch(state.pickerWatchId);
      if (w && !w.campgrounds.some((x) => x.id === added.id)) {
        w.campgrounds.push({ id: added.id, name: added.name });
      }
      renderPickerList();
      renderCampgroundLibrary();
      onConfigMutated();
    });

    document.getElementById('closePickerBtn').addEventListener('click', () => {
      document.getElementById('pickerModal').classList.remove('open');
    });

    document.getElementById('saveBtn').addEventListener('click', handleSave);
    document.getElementById('discardBtn').addEventListener('click', () => {
      state.config = normalizeConfig(JSON.parse(state.savedSnapshot));
      renderAll();
      showToast('已还原未保存的改动');
    });

    document.getElementById('runNowBtn').addEventListener('click', handleRunNow);
    document.getElementById('testEmailBtn').addEventListener('click', handleTestEmail);

    document.getElementById('cooldownInput').addEventListener('change', (e) => {
      state.config.cooldown_minutes = Math.max(10, Number(e.target.value) || 180);
      updateSaveBar();
    });

    document.getElementById('maxEmailInput').addEventListener('change', (e) => {
      state.config.max_matches_per_email = Math.max(5, Number(e.target.value) || 25);
      updateSaveBar();
    });

    document.getElementById('timezoneSelect').addEventListener('change', (e) => {
      state.config.timezone = e.target.value;
      updateSaveBar();
    });

    document.getElementById('copyConfigBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(`${JSON.stringify(state.config, null, 2)}\n`);
        showToast('已复制 config.json 内容', 'success');
      } catch {
        showToast('复制失败，请改用下载按钮', 'error');
      }
    });

    document.getElementById('downloadConfigBtn').addEventListener('click', () => {
      const blob = new Blob([`${JSON.stringify(state.config, null, 2)}\n`], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'config.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById('refreshRepoBtn').addEventListener('click', async () => {
      if (!isConnected()) {
        openConnectModal();
        return;
      }
      try {
        await pullFromGitHub();
        renderAll();
        showToast('已从 GitHub 拉取最新配置和状态', 'success');
      } catch (err) {
        showToast(`拉取失败：${err.message}`, 'error');
      }
    });

    // Close modals when clicking backdrop
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.remove('open');
      });
    });
  }

  async function boot() {
    initEvents();
    const localCfg = loadJsonStorage(STORAGE_CONFIG_KEY, null);
    state.config = normalizeConfig(localCfg || DEFAULT_CONFIG);
    state.savedSnapshot = JSON.stringify(state.config);
    renderAll();

    if (isConnected()) {
      try {
        await pullFromGitHub();
        renderAll();
      } catch (err) {
        showToast(`自动同步失败：${err.message}`, 'error');
      }
    }
  }

  boot();
})();
