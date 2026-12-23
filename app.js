/* ============================================================
   慢慢急 · 投放工作台  ——  核心逻辑（纯前端 / localStorage）
   ============================================================ */
(function () {
  'use strict';

  const STORAGE_KEY = 'feichi_campaign_workbench_v1';
  // 投放事件配置：新增 FO 等事件时，只需在这里补一项，不用改创建/断更主流程
  const EVENT_CONFIG = {
    'UAC2.5': {
      label: 'UAC2.5',
      countOptions: [1, 2],
      needGoals: false,
      supportGapCheck: true,
      accountStrategy: 'new-first'
    },
    'ROAS3.0': {
      label: 'ROAS3.0',
      countOptions: [1, 2],
      needGoals: true,
      supportGapCheck: true,
      accountStrategy: 'alternating'
    }
  };
  const EVENTS = Object.keys(EVENT_CONFIG);
  const ADD_MODES = [
    { id: 'product', label: '按产品添加' },
    { id: 'account', label: '按账户添加' }
  ];
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  // 账户清单：新 = ALL，旧 = PT（示例数据，均为脱敏占位，请到设置页替换为自己的账户）
  const DEFAULT_ACCOUNTS = {
    EFP: [{ name: 'DEMO_EFP_0001_USD_1', id: 'DEMO0001', type: 'old' }],
    EMS: [
      { name: 'DEMO_EMS_0002_USD_1', id: 'DEMO0002', type: 'old' },
      { name: 'DEMO_EMS_0003_USD_1', id: 'DEMO0003', type: 'new' }
    ],
    FFB: [
      { name: 'DEMO_FFB_0004_USD_1', id: 'DEMO0004', type: 'new' },
      { name: 'DEMO_FFB_0005_USD_1', id: 'DEMO0005', type: 'old' },
      { name: 'DEMO_FFB_0006_USD_1', id: 'DEMO0006', type: 'new' }
    ],
    SJT: [
      { name: 'DEMO_SJT_0007_USD_1', id: 'DEMO0007', type: 'new' },
      { name: 'DEMO_SJT_0008_USD_1', id: 'DEMO0008', type: 'old' }
    ],
    SUM: [
      { name: 'DEMO_SUM_0009_USD_1', id: 'DEMO0009', type: 'old' },
      { name: 'DEMO_SUM_0010_USD_1', id: 'DEMO0010', type: 'new' }
    ],
    TPO: [
      { name: 'DEMO_TPO_0011_USD_1', id: 'DEMO0011', type: 'old' },
      { name: 'DEMO_TPO_0012_USD_1', id: 'DEMO0012', type: 'new' }
    ]
  };
  // 处理号基准：某日期对应的「处理N」号，按自然日推算
  const DEFAULT_PROCESS_BASE = { date: '2026-12-15', number: 78 };
  // 工作天数基准：某日期是当月第几个工作日（仅周一至周五）
  const DEFAULT_WORKDAY_BASE = { date: '2026-12-15', number: 11 };
  // 目标产品：UAC 断更排查与 ROAS 规则共用；连续 3 天无「UAC2.5 + 目标国任一」任务则在第 4 天提醒
  const DEFAULT_MONITOR_PRODUCTS = ['FFB', 'SUM', 'TPO'];
  const WATCH_COUNTRIES = ['ID', 'BR', 'US', 'VN', 'TH'];
  // ROAS3.0 默认目标：选中 3.0 且尚未设置目标时自动预置 90
  const DEFAULT_ROAS_GOAL = 'goal90';
  const DEFAULT_SETTINGS = {
    products: ['FFB', 'SUM', 'TPO', 'EMS', 'SJT', 'EFP'],
    countries: ['BR', 'ID', 'VN', 'US', 'TH'],
    goals: ['70', '80'],
    accounts: JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS)),
    processBase: Object.assign({}, DEFAULT_PROCESS_BASE),
    workdayBase: Object.assign({}, DEFAULT_WORKDAY_BASE),
    monitorProducts: DEFAULT_MONITOR_PRODUCTS.slice(),
    monitorCountries: WATCH_COUNTRIES.slice(),
    // 每日补建规则：key = 产品|国家，value = 每账户每天条数
    dailyBuild: { 'TPO|ID': 2 },
    // 规则加量：默认阈值与规则国家（目标产品统一取 settings.monitorProducts）
    ruleConfig: {
      countries: WATCH_COUNTRIES.slice(),
      minCount: 5,
      rule1Count: 2,
      rule2Count: 1,
      goalA: 'goal70',
      goalB: 'goal80',
      goalID: 'goal90',
      gapDays: 3,
      gapCount: 1,
      coverDays: 7,
      coverCount: 2
    }
  };

  let store = loadStore();
  let draft = normalizeDraft(store.lastDraft);
  let currentDate = todayStr();
  let lastKnownToday = currentDate; // 跨天检测锚点：页面长期打开时自动刷新只读状态
  let lastKnownLockCutoff = lockCutoffDate(); // 中午 12:00 锁定切换锚点
  let readOnly = false; // 历史日期（早于今天）只读：可查看，不可勾选/编辑/追加
  let undoStack = []; // 「追加到清单」操作历史栈：每项为追加前的 { date, tasks, summaryLog } 快照，支持连续多步撤回
  let applyConfigCollapsed = null; // 配置区收起/展开，bindEvents 中赋值，setDate 中调用
  // UAC 断更排查：面板展开状态持久化，刷新后仍能看见昨天展开的待补项
  let gapExpanded = !!(store.ui && store.ui.gapExpanded);
  // 设置页「广告账户」折叠状态持久化，刷新后保持
  let accountCollapsed = !!(store.ui && store.ui.accountCollapsed);
  // 日报页「按日期查看」折叠状态持久化，刷新后保持
  let historyCollapsed = !!(store.ui && store.ui.historyCollapsed);
  let applyHistoryCollapsed = null;
  let gridDetail = null; // 七天建记录网格的明细展开项：{ date, product, event }
  let dailyAddOpen = false; // 设置页「添加每日补建规则」表单是否展开
  let lastStoreBytes = null; // 上次成功保存的字节数，避免每次渲染重复全量序列化
  let storageFailed = false; // 本地存储写入失败时展示常驻横幅，不被成功 toast 覆盖

  /* ---------------- 工具函数 ---------------- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function shiftDate(str, days) {
    const [y, m, d] = str.split('-').map(Number);
    const dt = new Date(y, m - 1, d + days);
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  }
  // 锁定口径：前一天可编辑到次日中午 12:00，12:00 起锁定；更早日期始终锁定，今天始终可编辑
  function lockCutoffDate() {
    return new Date().getHours() < 12 ? shiftDate(todayStr(), -1) : todayStr();
  }
  function isDateLocked(dateStr) {
    return !!dateStr && dateStr < lockCutoffDate();
  }
  function weekdayOf(str) {
    const [y, m, d] = str.split('-').map(Number);
    return WEEK[new Date(y, m - 1, d).getDay()];
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  function normGoal(v) {
    let s = String(v).trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return '';
    s = s.replace(/^goal/, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return 'goal' + s;
  }
  function eventConfig(event) {
    return EVENT_CONFIG[event] || { label: event || '', countOptions: [1, 2], needGoals: false, supportGapCheck: false, accountStrategy: 'new-first' };
  }
  function countOptions(event) {
    const opts = eventConfig(event).countOptions;
    return Array.isArray(opts) && opts.length ? opts : [1, 2];
  }
  function normalizeCount(v, event) {
    const opts = countOptions(event);
    const n = Number(v);
    return opts.includes(n) ? n : opts[0];
  }
  function normalizeAddMode(v) {
    return v === 'account' ? 'account' : 'product';
  }
  function accountKey(product, name) {
    return product + '|' + name;
  }
  function splitAccountKey(key) {
    const s = String(key || '');
    const i = s.indexOf('|');
    if (i <= 0 || i === s.length - 1) return null;
    return { product: s.slice(0, i), name: s.slice(i + 1) };
  }
  // 内部统一保留 goal 前缀（如 goal90），界面只显示数字（如 90）
  function displayGoal(g) {
    return String(g == null ? '' : g).replace(/^goal/i, '');
  }
  // 目标 90 用绿色区分；其它目标保持原样式
  function goalClass(g) {
    return displayGoal(g) === '90' ? ' goal-90' : '';
  }
  // 账户简称：产品_日期（新/旧），例如 DEMO_FFB_0331_USD_1 → FFB_0331（新）
  function accountShortLabel(product, acc) {
    const parts = String(acc && acc.name || '').split('_');
    const idx = parts.indexOf(product);
    const num = idx >= 0 ? parts.slice(idx + 1).find(x => /^\d+$/.test(x)) : null;
    const short = num ? `${product}_${num}` : String(acc && acc.name || '');
    const type = acc && acc.type === 'new' ? '新' : acc && acc.type === 'old' ? '旧' : '';
    return `${short}${type ? '（' + type + '）' : ''}`;
  }
  function normalizeProcessBase(b) {
    if (b && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && Number.isFinite(Number(b.number))) {
      return { date: b.date, number: Number(b.number) };
    }
    return Object.assign({}, DEFAULT_PROCESS_BASE);
  }
  function normalizeWorkdayBase(b) {
    if (b && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && Number.isFinite(Number(b.number)) && Number(b.number) >= 0) {
      return { date: b.date, number: Number(b.number) };
    }
    return Object.assign({}, DEFAULT_WORKDAY_BASE);
  }
  // 监控产品：过滤掉已在产品列表中不存在的项；未提供则用默认
  function normalizeMonitorProducts(list, products) {
    if (!Array.isArray(list)) return DEFAULT_MONITOR_PRODUCTS.filter(p => !products || products.includes(p));
    return list.filter((p, i) => typeof p === 'string' && (!products || products.includes(p)) && list.indexOf(p) === i);
  }
  function normalizeMonitorCountries(list, countries) {
    // 旧数据没有该字段时沿用内置五国；用户主动清空（[]）则保留为空
    if (!Array.isArray(list)) return WATCH_COUNTRIES.slice();
    return list.filter((c, i) => typeof c === 'string' && (!countries || countries.includes(c)) && list.indexOf(c) === i);
  }
  function watchCountries() {
    return Array.isArray(store.settings.monitorCountries)
      ? store.settings.monitorCountries
      : WATCH_COUNTRIES.slice();
  }
  // 每日补建规则：key = 产品|国家，value = 每账户每天条数
  function makeBuildKey(product, country) { return product + '|' + country; }
  function splitBuildKey(k) {
    const s = String(k), i = s.indexOf('|');
    if (i < 0) return null;
    const product = s.slice(0, i), country = s.slice(i + 1);
    return product && country ? { product, country } : null;
  }
  // 兼容旧版「产品→条数」（展开到各监控国家）与 tpoDaily 开关
  function normalizeDailyBuild(v, settings) {
    const products = (settings && settings.products) || [];
    const countries = (settings && settings.countries) || [];
    const watch = (settings && Array.isArray(settings.monitorCountries) && settings.monitorCountries.length)
      ? settings.monitorCountries : (countries.length ? countries : WATCH_COUNTRIES);
    const out = {};
    const put = (p, c, n) => {
      const num = Number(n);
      if (products.includes(p) && countries.includes(c) && Number.isFinite(num) && num >= 1 && num <= 20) {
        out[makeBuildKey(p, c)] = Math.floor(num);
      }
    };
    // 旧数据「产品:条数」语义是每账户总共 N 条，迁移时落到第一个监控国家，避免条数翻倍
    const fallbackCountry = watch[0] || countries[0] || WATCH_COUNTRIES[0];
    const migrate = (p, n) => {
      const num = Number(n);
      if (products.includes(p) && fallbackCountry && Number.isFinite(num) && num >= 1 && num <= 20) put(p, fallbackCountry, num);
    };
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.some(k => String(k).includes('|'))) {
        keys.forEach(k => { const parts = splitBuildKey(k); if (parts) put(parts.product, parts.country, v[k]); });
        return out;
      }
      keys.forEach(p => migrate(p, v[p]));
      return out;
    }
    const old = settings && settings.tpoDaily;
    if (old && old.enabled === true && products.includes('TPO')) migrate('TPO', old.perAccount || 2);
    return out;
  }
  // 规则加量配置：国家必须仍在设置列表里；数值阈值兜底为默认（目标产品统一取 settings.monitorProducts）
  function normalizeRuleConfig(v, settings) {
    const def = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.ruleConfig));
    if (!v || typeof v !== 'object') return def;
    const countries = (settings && Array.isArray(settings.countries)) ? settings.countries : DEFAULT_SETTINGS.countries;
    if (Array.isArray(v.countries)) {
      const list = v.countries.filter((c, i) => typeof c === 'string' && countries.includes(c) && v.countries.indexOf(c) === i);
      if (list.length) def.countries = list;
    }
    const num = (key, lo, hi) => {
      const n = Number(v[key]);
      if (Number.isFinite(n)) def[key] = Math.min(hi, Math.max(lo, Math.floor(n)));
    };
    num('minCount', 1, 99);
    num('rule1Count', 1, 10);
    num('rule2Count', 1, 10);
    num('gapDays', 1, 7);
    num('gapCount', 1, 10);
    num('coverDays', 1, 30);
    num('coverCount', 1, 10);
    ['goalA', 'goalB', 'goalID'].forEach(k => {
      const g = normGoal(v[k]);
      if (g) def[k] = g;
    });
    return def;
  }
  // 规则加量录入数据结构：counts/lit 均以 产品|国家 为 key
  // counts = 3.0 现有条数；lit = 点亮状态（{ on:true, uac:1|2 } 或 { on:false }）
  function emptyRuleInput() {
    return { counts: {}, lit: {}, suggestions: [], generated: false, parsedAt: null };
  }
  function normalizeRuleInput(v) {
    const base = emptyRuleInput();
    if (!v || typeof v !== 'object') return base;
    if (v.counts && typeof v.counts === 'object' && !Array.isArray(v.counts)) base.counts = v.counts;
    if (v.lit && typeof v.lit === 'object' && !Array.isArray(v.lit)) {
      Object.keys(v.lit).forEach(k => {
        const cell = v.lit[k];
        if (cell && typeof cell === 'object') base.lit[k] = { on: !!cell.on, uac: cell.uac === 1 ? 1 : 2 };
      });
    }
    // 兼容旧版：曾有 roi/acct 表，升级后不再使用，忽略即可
    base.suggestions = Array.isArray(v.suggestions) ? v.suggestions.filter(isPlainObject) : [];
    base.generated = !!v.generated;
    base.parsedAt = v.parsedAt || null;
    return base;
  }
  function ruleInputOf(dateStr) {
    const rec = store.dates[dateStr || currentDate] || (store.dates[dateStr || currentDate] = {});
    if (!rec.ruleInput) rec.ruleInput = emptyRuleInput();
    return rec.ruleInput;
  }
  // 账户清单：字段缺失或结构非法时用默认账户补回；用户主动清空为 [] 时保留空列表
  function normalizeAccounts(accs) {
    const out = (accs && typeof accs === 'object' && !Array.isArray(accs)) ? accs : {};
    Object.keys(DEFAULT_ACCOUNTS).forEach(p => {
      if (!Object.prototype.hasOwnProperty.call(out, p)) {
        out[p] = JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS[p]));
        return;
      }
      const cur = out[p];
      if (!Array.isArray(cur) ||
          !cur.every(a => a && typeof a.name === 'string' && a.name.trim() && typeof a.id === 'string')) {
        out[p] = JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS[p]));
      }
    });
    return out;
  }
  function isPlainObject(v) { return !!(v && typeof v === 'object' && !Array.isArray(v)); }
  function validDateKey(d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const [y, m, day] = d.split('-').map(Number);
    const dt = new Date(y, m - 1, day);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === day;
  }
  // 单日记录清洗：任务/摘要必须是数组，受限/录入必须是对象，非法日期键直接丢弃
  function sanitizeRec(rec) {
    if (!isPlainObject(rec)) return {};
    const out = Object.assign({}, rec);
    if (Array.isArray(out.tasks)) out.tasks = out.tasks.filter(t => isPlainObject(t) && typeof t.id === 'string');
    else delete out.tasks;
    if (!Array.isArray(out.summaryLog)) delete out.summaryLog;
    if (isPlainObject(out.restricted)) {
      if (!Array.isArray(out.restricted.items)) out.restricted = Object.assign({}, out.restricted, { items: [] });
    } else delete out.restricted;
    if (isPlainObject(out.ruleInput)) out.ruleInput = normalizeRuleInput(out.ruleInput);
    else delete out.ruleInput;
    if (isPlainObject(out.addedBrief)) {
      const brief = {};
      Object.keys(out.addedBrief).forEach(k => {
        if (typeof out.addedBrief[k] === 'string') brief[k] = out.addedBrief[k];
      });
      out.addedBrief = brief;
    } else delete out.addedBrief;
    return out;
  }
  // 载入与导入共用：先严格校验结构，再逐字段补默认，避免畸形数据导致渲染抛错或日期污染
  function sanitizeStore(data) {
    if (!isPlainObject(data) || !isPlainObject(data.settings) || !isPlainObject(data.dates)) {
      throw new Error('文件格式不正确');
    }
    const settings = Object.assign({}, data.settings);
    const dates = {};
    Object.keys(data.dates).forEach(d => {
      if (validDateKey(d)) dates[d] = sanitizeRec(data.dates[d]);
    });
    ['products', 'countries', 'goals'].forEach(k => {
      if (!Array.isArray(settings[k])) settings[k] = DEFAULT_SETTINGS[k].slice();
      else settings[k] = settings[k].filter(x => typeof x === 'string');
    });
    settings.accounts = normalizeAccounts(settings.accounts);
    settings.processBase = normalizeProcessBase(settings.processBase);
    settings.workdayBase = normalizeWorkdayBase(settings.workdayBase);
    settings.monitorProducts = normalizeMonitorProducts(settings.monitorProducts, settings.products);
    settings.monitorCountries = normalizeMonitorCountries(settings.monitorCountries, settings.countries);
    settings.dailyBuild = normalizeDailyBuild(settings.dailyBuild, settings);
    settings.ruleConfig = normalizeRuleConfig(settings.ruleConfig, settings);
    return {
      settings, dates,
      lastDraft: isPlainObject(data.lastDraft) ? data.lastDraft : null,
      ui: isPlainObject(data.ui) ? data.ui : {}
    };
  }
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) throw new Error('empty');
      return sanitizeStore(JSON.parse(raw));
    } catch (e) {
      const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
      settings.ruleConfig = normalizeRuleConfig(settings.ruleConfig, settings);
      return { settings, dates: {}, lastDraft: null, ui: {} };
    }
  }
  function save() {
    try {
      const payload = JSON.stringify(store);
      localStorage.setItem(STORAGE_KEY, payload);
      lastStoreBytes = new Blob([payload]).size;
      if (storageFailed) {
        storageFailed = false;
        const bar = document.getElementById('storage-error');
        if (bar) bar.hidden = true;
      }
      return true;
    } catch (e) {
      storageFailed = true;
      const bar = document.getElementById('storage-error');
      if (bar) bar.hidden = false;
      toast('本地存储失败，本次修改未保存，请导出备份或清理数据', true);
      return false;
    }
  }
  function normalizeDraft(raw) {
    const s = store.settings;
    const safeProducts = Array.isArray(s.products) ? s.products : DEFAULT_SETTINGS.products;
    const safeCountries = Array.isArray(s.countries) ? s.countries : DEFAULT_SETTINGS.countries;
    const events = Array.isArray(raw && raw.events) ? raw.events.filter(x => EVENTS.includes(x)).slice(0, 1) : ['UAC2.5'];
    const event = events[0] || 'UAC2.5';
    // 从未设置过目标且选了 3.0 → 自动预置 90；用户主动清空的目标保持为空
    const goals = Array.isArray(raw && raw.goals)
      ? raw.goals.slice()
      : (events.includes('ROAS3.0') ? [DEFAULT_ROAS_GOAL] : []);
    const products = Array.isArray(raw && raw.products) ? raw.products.filter(x => safeProducts.includes(x)) : [];
    // 兼容旧草稿按事件分开存的 roasCount / uacCount；当前统一以 count 为准
    const oldCount = event === 'ROAS3.0' ? (raw && raw.roasCount) : (raw && raw.uacCount);
    const count = normalizeCount(raw && raw.count != null ? raw.count : oldCount, event);
    // 账户选择只在「按账户添加」模式下生效，并过滤掉已删除的账户/产品
    const selectedAccounts = Array.isArray(raw && raw.selectedAccounts)
      ? raw.selectedAccounts.filter(key => {
          const p = splitAccountKey(key);
          return p && products.includes(p.product) && (s.accounts[p.product] || []).some(a => a.name === p.name);
        })
      : [];
    return {
      // 首次进入（无草稿）不预选产品和国家；有草稿时沿用并过滤掉已删除项
      products,
      countries: Array.isArray(raw && raw.countries) ? raw.countries.filter(x => safeCountries.includes(x)) : [],
      events,
      goals,
      addMode: normalizeAddMode(raw && raw.addMode),
      selectedAccounts,
      count,
      configCollapsed: !!(raw && raw.configCollapsed)
    };
  }
  // 旧格式迁移：ALL/PT 映射到该产品第一个「新/旧」账户
  function migrateTasks() {
    let changed = false;
    Object.keys(store.dates).forEach(d => {
      const rec = store.dates[d];
      if (!rec || !Array.isArray(rec.tasks)) return;
      rec.tasks.forEach(t => {
        if (t.account && t.account !== 'ALL' && t.account !== 'PT') return;
        const wantType = t.account === 'PT' ? 'old' : 'new';
        const accs = store.settings.accounts[t.product] || [];
        const acc = accs.find(a => a.type === wantType) || accs[0];
        if (acc) {
          t.account = acc.name;
          t.accountId = acc.id;
          t.accountType = acc.type;
          t.seq = 1;
          if (String(t.id).split('|').length <= 5) {
            t.id = `${t.product}|${t.country}|${t.event}|${t.goal || ''}|${acc.name}|1`;
          }
        }
        changed = true;
      });
    });
    if (changed) save();
  }
  function markDraft() {
    store.lastDraft = JSON.parse(JSON.stringify(draft));
    save();
  }
  // 复制文本：优先 Clipboard API，失败降级到 execCommand（兼容 file:// 本地打开）
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  let toastTimer = null;
  let toastLockedUntil = 0;
  // critical=true 的失败提示保留更久，且期间不被紧随其后的「已添加」成功提示覆盖
  function toast(msg, critical) {
    const now = Date.now();
    if (!critical && now < toastLockedUntil) return;
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), critical ? 5000 : 2200);
    if (critical) toastLockedUntil = now + 5000;
  }
  function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }
  function getTasks() {
    return (store.dates[currentDate] && store.dates[currentDate].tasks) || [];
  }
  // 只在当前配置仍保留的产品范围内统计/展示：删除产品后其历史任务隐藏但数据保留
  function activeTasks(date) {
    const rec = store.dates[date || currentDate];
    const all = (rec && rec.tasks) || [];
    return all.filter(t => store.settings.products.includes(t.product));
  }
  function findTask(id) {
    return getTasks().find(t => t.id === id);
  }

  /* ---------------- 受限处理 ---------------- */
  // 账户名 → 标识：优先取「产品-4位数字」（如 DEMO_FFB_0331_USD_1 → FFB-0331）
  function accountLabel(name) {
    const s = String(name || '');
    for (const p of store.settings.products) {
      const m = s.match(new RegExp(p + '[_\\-](\\d{3,4})', 'i'));
      if (m) return `${p}-${m[1]}`;
    }
    return s;
  }
  // 当天受限记录对象：pathChecked / items[{name,label,groups}]（后缀已固定为按日期推算）
  function ensureRes(date) {
    if (!store.dates[date]) store.dates[date] = {};
    const rec = store.dates[date];
    if (!rec.restricted) {
      rec.restricted = { pathChecked: false, items: [] };
    }
    if (!Array.isArray(rec.restricted.items)) rec.restricted.items = [];
    if (!rec.restricted.reportExtra) rec.restricted.reportExtra = { videoUpdated: false, text: '' };
    return rec.restricted;
  }
  // 日报可选日期：所有有内容的日期 + 今天（自动跨天，无需先建 campaign）
  function reportDates() {
    const set = new Set();
    Object.keys(store.dates).forEach(d => {
      const rec = store.dates[d];
      if (!rec) return;
      const hasTasks = Array.isArray(rec.tasks) && rec.tasks.length > 0;
      const hasRes = rec.restricted && (rec.restricted.items || []).length > 0;
      // 待办勾选不写入日报，也不单独让某天进入日报下拉；只有自由文本算实质内容
      const hasExtra = rec.restricted && rec.restricted.reportExtra &&
        String(rec.restricted.reportExtra.text || '').trim();
      if (hasTasks || hasRes || hasExtra || (rec.restricted && rec.restricted.pathChecked)) set.add(d);
    });
    set.add(todayStr());
    return [...set].sort((a, b) => b.localeCompare(a));
  }
  // 历史列表只列真正有内容的日期；日报下拉仍保留今天（便于空态查看）
  function dateHasContent(date) {
    const rec = store.dates[date];
    if (!rec) return false;
    if (activeTasks(date).length) return true;
    if (Array.isArray(rec.summaryLog) && rec.summaryLog.length) return true;
    const r = rec.restricted;
    if (!r) return false;
    if (Array.isArray(r.items) && r.items.length) return true;
    if (r.pathChecked) return true;
    if (r.reportExtra && String(r.reportExtra.text || '').trim()) return true;
    return false;
  }
  function getRes() { return ensureRes(currentDate); }

  // 处理号：以基准日期=基准号为锚，按自然日 +1/-1 推算
  function processNoForDate(date) {
    const b = store.settings.processBase;
    const [by, bm, bd] = b.date.split('-').map(Number);
    const [y, m, d] = date.split('-').map(Number);
    const diff = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(by, bm - 1, bd)) / 86400000);
    return b.number + diff;
  }
  function autoSuffix(date) { return '_处理' + processNoForDate(date); }
  // 某日期是当月第几个工作日（从1号数起，只算周一至周五）
  function rawWorkdayOfMonth(date) {
    const [y, m, d] = date.split('-').map(Number);
    let count = 0;
    for (let day = 1; day <= d; day++) {
      const w = new Date(y, m - 1, day).getDay();
      if (w !== 0 && w !== 6) count++;
    }
    return count;
  }
  // 本月工作天数：每月重新从1数；若与基准同月则用基准校正节假日偏差
  function workdayCount(date) {
    const base = store.settings.workdayBase;
    const raw = rawWorkdayOfMonth(date);
    if (date.slice(0, 7) === base.date.slice(0, 7)) {
      return Math.max(0, raw + (base.number - rawWorkdayOfMonth(base.date)));
    }
    return raw;
  }
  // 事件任务判断：断更/补建都走这套通用口径，传国家则只看该国（各国独立判断）
  function hasEventTask(date, event, product, country) {
    const rec = store.dates[date];
    if (!rec || !Array.isArray(rec.tasks)) return false;
    return rec.tasks.some(t =>
      t.product === product && t.event === event &&
      (country ? t.country === country : watchCountries().includes(t.country)));
  }
  function hasUacTask(date, product, country) {
    return hasEventTask(date, 'UAC2.5', product, country);
  }
  // 断更判断下沉到「产品×国家」：某国在今天+前3天(D-1/D-2/D-3)都没 UAC 即断更
  // 返回 [{ product, countries: [缺的国家...] }]，按产品分组
  // 断更顺延：按产品+日期独立保存，与每日补建的顺延互不影响
  function gapSkipped(date, product) {
    const rec = store.dates[date];
    return !!(rec && rec.gapSkip && rec.gapSkip[product]);
  }
  // 通用事件断更规则：事件 × 产品 × 国家；当前只启用 UAC，未来 FO 等打开 supportGapCheck 即可
  function eventGapRules(event, date) {
    const cfg = eventConfig(event);
    if (!cfg.supportGapCheck) return [];
    const products = store.settings.monitorProducts || [];
    const watch = watchCountries();
    if (!products.length || !watch.length) return [];
    const days = [date, shiftDate(date, -1), shiftDate(date, -2), shiftDate(date, -3)];
    const out = [];
    products.forEach(p => {
      if (gapSkipped(date, p)) return; // 断更提醒已顺延一天
      const missing = watch.filter(c => days.every(d => !hasEventTask(d, event, p, c)));
      if (missing.length) out.push({ event, product: p, countries: missing });
    });
    return out;
  }
  function uacGapRules(date) {
    return eventGapRules('UAC2.5', date);
  }
  // 3.0 连续未添加：按「产品 × 国家」单独判断，不参与 UAC 断更口径
  // 目标产品某方向连续 coverDays 天（含今天）都没有 ROAS3.0 任务，第 N 天给该方向补 coverCount 条
  function coverSkipped(date, product) {
    const rec = store.dates[date];
    return !!(rec && rec.coverSkip && rec.coverSkip[product]);
  }
  function coverAddedToday(date, product) {
    const rec = store.dates[date];
    return !!(rec && rec.coverAdded && rec.coverAdded[product]);
  }
  // UAC 一键添加后的今日标记：断更 / 每日补建分别记，撤回添加时同步回退
  function addedUacToday(date, product, kind) {
    const rec = store.dates[date];
    if (!rec) return false;
    if (kind === 'gap') return !!(rec.gapAdded && rec.gapAdded[product]);
    if (kind === 'daily') return !!(rec.dailyAdded && rec.dailyAdded[product]);
    return !!((rec.gapAdded && rec.gapAdded[product]) || (rec.dailyAdded && rec.dailyAdded[product]));
  }
  function coverSkippedProducts(date) {
    return ruleProducts().filter(p => coverSkipped(date, p));
  }
  function roasCoverRules(date) {
    const cfg = ruleCfg();
    const countries = ruleCountries();
    const days = cfg.coverDays || 7;
    const per = cfg.coverCount || 2;
    const out = [];
    ruleProducts().forEach(p => {
      if (coverSkipped(date, p) || coverAddedToday(date, p)) return;
      if (!(store.settings.accounts[p] || []).length) return;
      const window = [];
      for (let i = days - 1; i >= 0; i--) window.push(shiftDate(date, -i));
      // 每个国家单独看：连续 7 天该方向都没有 ROAS3.0 即命中
      const missing = countries.filter(c => window.every(d => !hasEventTask(d, 'ROAS3.0', p, c)));
      if (!missing.length) return;
      const plan = [];
      missing.forEach(c => { for (let i = 0; i < per; i++) plan.push(c); });
      out.push({ product: p, missing, plan, per, days });
    });
    return out;
  }
  // 某产品某天的 UAC2.5 任务条数：传国家则按该国统计，否则按所有监控国家统计
  function uacTaskCount(date, product, account, country) {
    const rec = store.dates[date];
    if (!rec || !Array.isArray(rec.tasks)) return 0;
    return rec.tasks.filter(t =>
      t.product === product && t.event === 'UAC2.5' &&
      (country ? t.country === country : watchCountries().includes(t.country)) &&
      (!account || t.account === account)).length;
  }
  function dailyBuildMap() {
    return normalizeDailyBuild(store.settings.dailyBuild, store.settings);
  }
  // 规则数组：[{ key, product, country, per }]
  function dailyBuildRules() {
    const map = dailyBuildMap();
    return Object.keys(map).map(key => {
      const parts = splitBuildKey(key);
      return parts ? { key, product: parts.product, country: parts.country, per: map[key] } : null;
    }).filter(Boolean);
  }
  function dailySkipped(date, product) {
    const rec = store.dates[date];
    return !!(rec && rec.dailySkip && rec.dailySkip[product]);
  }
  // 每日补建：按产品聚合其下各「国家规则」，任一国家任一账户缺条就提醒；顺延一天按产品+日期
  function dailyMissing(date) {
    const rules = dailyBuildRules();
    if (!rules.length) return [];
    const byProduct = {};
    rules.forEach(r => { (byProduct[r.product] || (byProduct[r.product] = [])).push(r); });
    const out = [];
    Object.keys(byProduct).forEach(p => {
      const accs = store.settings.accounts[p] || [];
      if (!accs.length) return;
      const ruleDetails = byProduct[p].map(r => ({
        country: r.country, per: r.per, key: r.key,
        accounts: accs.map(acc => ({
          name: acc.name, id: acc.id, type: acc.type,
          have: uacTaskCount(date, p, acc.name, r.country), need: r.per
        })).filter(x => x.have < x.need)
      })).filter(d => d.accounts.length);
      if (!ruleDetails.length) return;
      out.push({ product: p, skipped: dailySkipped(date, p), rules: ruleDetails, per: byProduct[p][0].per });
    });
    return out.filter(x => !x.skipped);
  }
  // 迁移旧数据：清除旧的 suffix / suffixOverride 字段（后缀已改为固定推算）
  function migrateSuffix() {
    let changed = false;
    Object.keys(store.dates).forEach(d => {
      const r = store.dates[d] && store.dates[d].restricted;
      if (!r) return;
      if ('suffix' in r) { delete r.suffix; changed = true; }
      if ('suffixOverride' in r) { delete r.suffixOverride; changed = true; }
    });
    if (changed) save();
  }
  // 旧版 TPO 当日取消迁移为通用的「按产品顺延」
  function migrateDailySkip() {
    let changed = false;
    Object.keys(store.dates).forEach(d => {
      const r = store.dates[d];
      if (!r || !r.tpoSkip) return;
      r.dailySkip = Object.assign({}, r.dailySkip);
      r.dailySkip.TPO = true;
      delete r.tpoSkip;
      changed = true;
    });
    if (changed) save();
  }
  function allAccounts() {
    const out = [];
    store.settings.products.forEach(p => {
      (store.settings.accounts[p] || []).forEach(a => out.push(a));
    });
    return out;
  }
  // 可搜索账户下拉：两列显示「标识 | 账户名」，输入即时筛选
  function renderAccountPanel(filter) {
    const panel = document.getElementById('account-panel');
    const q = String(filter || '').trim().toLowerCase();
    const accs = allAccounts().filter(a => {
      const label = accountLabel(a.name);
      return !q || label.toLowerCase().includes(q) || String(a.name).toLowerCase().includes(q);
    });
    panel.innerHTML = accs.length
      ? accs.map(a => `<button type="button" class="combo-item" data-name="${esc(a.name)}">
          <span class="combo-label">${esc(accountLabel(a.name))}</span>
          <span class="combo-name">${esc(a.name)}</span>
        </button>`).join('')
      : '<div class="combo-empty">无匹配账户</div>';
    panel.hidden = false;
  }
  function selectAccount(name) {
    const acc = allAccounts().find(a => a.name === name);
    if (!acc) return;
    document.getElementById('restricted-account').value = name;
    document.getElementById('account-search').value = `${accountLabel(name)} · ${name}`;
    document.getElementById('account-panel').hidden = true;
  }
  function renderRestricted() {
    const r = getRes();
    // 与 campaign搭建 一致的日期选择器：同样不允许选未来
    const rdp = document.getElementById('restricted-date-picker');
    if (rdp) { rdp.max = todayStr(); rdp.value = currentDate; }
    renderProcessBase();
    renderWorkdayBase();
    const suffixValue = autoSuffix(currentDate);
    document.getElementById('handle-suffix-text').textContent = suffixValue;
    const suffixBtn = document.getElementById('handle-suffix');
    suffixBtn.dataset.copy = suffixValue;
    suffixBtn.title = '按基准与日期自动算出，点击即可复制';

    // 回显已选账户；账户已被删除时清空选择
    const hidden = document.getElementById('restricted-account');
    const chosen = hidden.value;
    if (chosen && allAccounts().some(a => a.name === chosen)) {
      document.getElementById('account-search').value = `${accountLabel(chosen)} · ${chosen}`;
    } else {
      hidden.value = '';
      document.getElementById('account-search').value = '';
    }
    document.getElementById('account-panel').hidden = true;

    const list = document.getElementById('restricted-list');
    if (!r.items.length) {
      list.innerHTML = '<div class="restricted-empty">暂无受限记录</div>';
      return;
    }
    list.innerHTML = r.items.map((it, i) =>
      `<div class="restricted-item">
        <span class="ri-label">${esc(it.label)}</span>
        <span class="ri-groups">共 ${esc(it.groups)} 组</span>
        <button type="button" class="ri-del" data-index="${i}" title="删除" ${readOnly ? 'disabled' : ''}>×</button>
      </div>`
    ).join('');
  }
  function addRestriction() {
    if (readOnly) { toast('查看模式不能添加受限记录'); return; }
    const name = document.getElementById('restricted-account').value;
    const groups = parseInt(document.getElementById('restricted-groups').value, 10);
    if (!name) { toast('请先选择账户'); return; }
    if (!groups || groups < 1) { toast('请输入有效的组数'); return; }
    const r = getRes();
    const label = accountLabel(name);
    const exist = r.items.find(x => x.name === name);
    if (exist) exist.groups = groups;
    else r.items.push({ name, label, groups });
    document.getElementById('restricted-groups').value = '';
    document.getElementById('restricted-account').value = '';
    document.getElementById('account-search').value = '';
    document.getElementById('account-panel').hidden = true;
    save();
    renderRestricted();
    renderHistory();
    toast(exist ? '已更新组数' : '已添加受限记录');
  }
  function removeRestriction(index) {
    if (readOnly) { toast('查看模式不能删除受限记录'); return; }
    const r = getRes();
    if (!r.items[index]) return;
    r.items.splice(index, 1);
    save();
    renderRestricted();
    renderHistory();
    toast('已删除受限记录');
  }

  /* ---------------- 导航 / 日期 ---------------- */
  function switchView(name) {
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function setDate(dateStr, opts) {
    currentDate = dateStr;
    // 前一天可编辑到次日中午 12:00，12:00 起只读；「历史记录 → 查看清单」进入时强制只读
    readOnly = isDateLocked(dateStr) || !!(opts && opts.viewOnly);
    // 日期选择器不允许选未来（与受限页/日报规则一致）
    const picker = document.getElementById('date-picker');
    if (picker) { picker.max = todayStr(); picker.value = dateStr; }
    const rpicker = document.getElementById('restricted-date-picker');
    if (rpicker) { rpicker.max = todayStr(); rpicker.value = dateStr; }
    // 日报日期框三处联动：与搭建页/受限页保持同一天
    const reportPicker = document.getElementById('report-date');
    if (reportPicker) { reportPicker.max = todayStr(); reportPicker.value = dateStr; }
    const rec = store.dates[dateStr];
    if (rec && rec.draft) draft = normalizeDraft(rec.draft);
    else draft = normalizeDraft(store.lastDraft);
    renderConfig();
    // 配置区折叠状态跟随当天草稿
    if (applyConfigCollapsed) applyConfigCollapsed(draft.configCollapsed);
    renderOverview();
    renderList();
    renderRestricted();
    renderUacGapAlert();
    renderRules();
    // 日报文本与历史列表随日期联动刷新（日期框已在上方同步为 dateStr）
    if (typeof renderReport === 'function') renderReport();
    renderHistory();
    applyReadOnly();
  }
  // 历史日期只读：禁用会改动数据的入口，顶部给出提示
  function applyReadOnly() {
    // 所有会写入数据的入口都随只读禁用：清单操作 + 配置区 + 受限表单
    const ids = ['head-check', 'generate-btn', 'undo-add', 'check-all', 'uncheck-all', 'clear-day', 'restricted-add',
      'goal-input', 'account-search', 'restricted-groups', 'clear-summary',
      'add-mode-chips', 'account-chips', 'build-account-chips', 'account-select-all', 'reset-config'];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.disabled = readOnly || (id === 'undo-add' && undoStack.length === 0);
    });
    syncUndoButtons();
    const badge = document.getElementById('readonly-badge');
    if (badge) badge.hidden = !readOnly;
    const hint = document.getElementById('config-readonly-hint');
    if (hint) hint.hidden = !readOnly;
  }
  function updateSidebarDate() {
    document.getElementById('side-today').textContent = `${todayStr()} ${weekdayOf(todayStr())}`;
  }
  // 跨天 / 中午 12:00 自动切换：页面长期开着时刷新只读状态与侧边栏日期，避免锁定期后继续写入
  function checkDayRollover() {
    const now = todayStr();
    const cutoff = lockCutoffDate();
    const dayChanged = now !== lastKnownToday;
    const lockChanged = cutoff !== lastKnownLockCutoff;
    if (!dayChanged && !lockChanged) return;
    lastKnownToday = now;
    lastKnownLockCutoff = cutoff;
    closeLitPicker();
    updateSidebarDate();
    setDate(dayChanged ? now : currentDate);
    toast(dayChanged ? '已进入 ' + now + '，已切换到新的一天' : '已过中午 12:00，前一天记录已锁定');
  }

  /* ---------------- 配置区 ---------------- */
  function renderChips(id, items, selected, variant, labelFn) {
    const el = document.getElementById(id);
    // 配置区 chips 随只读禁用；设置页 chips（monitor-*）不受影响
    const locked = readOnly && /^(product|country|event|account|add-mode|build-account)-chips$/.test(id);
    el.innerHTML = items.map(it => {
      const cls = variant ? variant(it) : '';
      const label = labelFn ? labelFn(it) : it;
      return `<button type="button" class="chip ${cls} ${selected.includes(it) ? 'selected' : ''}" data-value="${esc(it)}" ${locked ? 'disabled' : ''}>${esc(label)}</button>`;
    }).join('');
  }
  function renderGoalTags() {
    const wrap = document.getElementById('goal-tags-wrap');
    const input = document.getElementById('goal-input');
    wrap.querySelectorAll('.tag').forEach(n => n.remove());
    draft.goals.forEach(g => {
      const el = document.createElement('span');
      el.className = 'tag' + goalClass(g);
      el.innerHTML = `${esc(displayGoal(g))} <button type="button" data-goal="${esc(g)}" title="移除" ${readOnly ? 'disabled' : ''}>×</button>`;
      wrap.insertBefore(el, input);
    });
  }
  function renderQuickGoals() {
    const el = document.getElementById('quick-goals');
    const items = store.settings.goals;
    el.innerHTML = items.length
      ? `<span class="qg-label">常用：</span>` + items.map(g => `<button type="button" class="quick-goal${goalClass(g)}" data-goal="${esc(g)}" ${readOnly ? 'disabled' : ''}>${esc(displayGoal(g))}</button>`).join('')
      : '';
  }
  // 「按账户添加」下真正选中的账户：key = 产品|账户名，避免不同产品同名账户混淆
  function accountDefsFor(d) {
    const out = [];
    const products = (d && d.products) || [];
    ((d && d.selectedAccounts) || []).forEach(key => {
      const parts = splitAccountKey(key);
      if (!parts || !products.includes(parts.product)) return;
      const acc = (store.settings.accounts[parts.product] || []).find(a => a.name === parts.name);
      if (acc) out.push({ key, product: parts.product, account: acc });
    });
    return out;
  }
  function selectedAccountDefs() {
    return accountDefsFor(draft);
  }
  function previewCount() {
    let n = 0;
    const accountMode = draft.addMode === 'account';
    const groups = accountMode
      ? selectedAccountDefs().map(x => ({ product: x.product, accounts: [x.account] }))
      : draft.products.map(p => ({ product: p, accounts: store.settings.accounts[p] || [] }));
    groups.forEach(g => {
      draft.countries.forEach(() => {
        draft.events.forEach(e => {
          const goals = eventConfig(e).needGoals ? (draft.goals.length || 1) : 1;
          n += draft.count * goals;
        });
      });
    });
    return n;
  }
  function updatePreview() {
    const el = document.getElementById('preview-text');
    const missing = [];
    if (!draft.products.length) missing.push('产品');
    if (!draft.countries.length) missing.push('国家');
    if (!draft.events.length) missing.push('事件类型');
    if (draft.events.some(e => eventConfig(e).needGoals) && !draft.goals.length) missing.push('ROAS 目标');
    if (draft.addMode === 'account' && !selectedAccountDefs().length) missing.push('账户');
    if (missing.length) {
      el.innerHTML = `还需选择：<strong>${missing.join('、')}</strong>`;
      return;
    }
    const existing = activeTasks().length;
    const suffix = existing ? ` · 当前已有 ${existing} 条` : '';
    const event = draft.events[0] || 'UAC2.5';
    const goalPart = eventConfig(event).needGoals ? ` × ${draft.goals.length || 1} 目标` : '';
    const detail = draft.addMode === 'account'
      ? `${selectedAccountDefs().length} 账户 × ${draft.countries.length} 国家${goalPart} · 每账户 ${draft.count} 条`
      : `${draft.products.length} 产品 × ${draft.countries.length} 国家${goalPart} · 每产品×国家 ${draft.count} 条`;
    el.innerHTML = `预计新增 <strong>${previewCount()}</strong> 条 campaign（${detail}）${suffix}`;
  }
  function renderConfig() {
    renderChips('product-chips', store.settings.products, draft.products);
    renderChips('country-chips', store.settings.countries, draft.countries);
    renderChips('event-chips', EVENTS, draft.events, e => e === 'UAC2.5' ? 'event-uac' : 'event-roas');
    renderChips('add-mode-chips', ADD_MODES.map(m => m.id), [draft.addMode], null,
      id => ADD_MODES.find(m => m.id === id).label);

    const event = draft.events[0] || 'UAC2.5';
    const opts = countOptions(event);
    const accountMode = draft.addMode === 'account';
    const countLabel = document.getElementById('count-row-label');
    if (countLabel) countLabel.textContent = `${eventConfig(event).label} 创建条数`;
    // 条数按钮只写「N 条」，计算口径由左侧小字说明，避免重复备注
    renderChips('account-chips', opts.map(String), [String(draft.count)], null,
      v => `${v} 条`);

    const accountRow = document.getElementById('build-account-row');
    if (accountRow) accountRow.hidden = !accountMode;
    const visibleAccountKeys = [];
    draft.products.forEach(p => {
      (store.settings.accounts[p] || []).forEach(acc => visibleAccountKeys.push(accountKey(p, acc.name)));
    });
    if (accountMode) {
      renderChips('build-account-chips', visibleAccountKeys, draft.selectedAccounts, null, key => {
        const parts = splitAccountKey(key);
        if (!parts) return key;
        const acc = (store.settings.accounts[parts.product] || []).find(a => a.name === parts.name);
        return acc ? accountShortLabel(parts.product, acc) : parts.name;
      });
      // 全选按钮只针对当前产品过滤后可见的账户，已全选时可一键取消
      const selectAll = document.getElementById('account-select-all');
      const allSelected = visibleAccountKeys.length > 0 &&
        visibleAccountKeys.every(k => draft.selectedAccounts.includes(k));
      if (selectAll) {
        selectAll.textContent = allSelected ? '取消全选' : '全选';
        selectAll.disabled = readOnly || visibleAccountKeys.length === 0;
      }
    } else {
      // 切回按产品模式时清掉隐藏区，避免旧账户 chip 残留
      const chipBox = document.getElementById('build-account-chips');
      if (chipBox) chipBox.innerHTML = '';
    }

    const roasOn = draft.events.some(e => eventConfig(e).needGoals);
    document.getElementById('goals-row').hidden = !roasOn;
    renderGoalTags();
    renderQuickGoals();
    updatePreview();
    renderConfigSummary();
  }

  // 重置当前配置草稿：只改配置区，不动清单/摘要/历史/设置页基础数据
  function resetConfig() {
    if (readOnly) { toast('查看模式不能重置配置'); return; }
    const collapsed = !!draft.configCollapsed;
    draft = normalizeDraft(null);
    draft.configCollapsed = collapsed;
    const rec = store.dates[currentDate];
    if (rec) rec.draft = JSON.parse(JSON.stringify(draft));
    markDraft();
    renderConfig();
    toast('已重置配置');
  }

  /* ---------------- 侧边栏便签 ---------------- */
  // 全局固定便签：存 ui.note，不按日期切换，不写入日报/CSV
  function sideNoteValue() {
    return store.ui && typeof store.ui.note === 'string' ? store.ui.note : '';
  }
  function renderSideNote() {
    const input = document.getElementById('side-note-input');
    if (input) input.value = sideNoteValue();
  }
  function saveSideNote(value) {
    store.ui = store.ui || {};
    store.ui.note = String(value || '');
    save();
    updateStorageHint();
  }

  /* ---------------- 概览 ---------------- */
  function renderOverview() {
    const tasks = activeTasks();
    const card = document.getElementById('overview-card');
    card.hidden = tasks.length === 0;
    if (!tasks.length) {
      document.getElementById('stat-done').textContent = '0';
      document.getElementById('stat-total').textContent = '0';
      document.getElementById('stat-percent-text').textContent = '0%';
      document.getElementById('progress-fill').style.width = '0%';
      return;
    }
    const done = tasks.filter(t => t.done).length;
    const pct = Math.round(done / tasks.length * 100);
    document.getElementById('stat-done').textContent = done;
    document.getElementById('stat-total').textContent = tasks.length;
    document.getElementById('stat-percent-text').textContent = pct + '%';
    document.getElementById('progress-fill').style.width = pct + '%';
    const uac = tasks.filter(t => t.event === 'UAC2.5');
    const roas = tasks.filter(t => t.event === 'ROAS3.0');
    document.getElementById('stat-uac').textContent = `${uac.filter(t => t.done).length} / ${uac.length}`;
    document.getElementById('stat-roas').textContent = `${roas.filter(t => t.done).length} / ${roas.length}`;
    document.getElementById('stat-countries').textContent = new Set(tasks.map(t => t.country)).size;
  }

  /* ---------------- 清单 ---------------- */
  function fillSelect(id, items, allLabel) {
    const sel = document.getElementById(id);
    const prev = sel.value;
    sel.innerHTML = `<option value="">${allLabel}</option>` + items.map(i => `<option value="${esc(i)}">${esc(i)}</option>`).join('');
    sel.value = items.includes(prev) ? prev : '';
  }
  function populateFilters() {
    fillSelect('filter-product', store.settings.products, '全部产品');
    fillSelect('filter-country', store.settings.countries, '全部国家');
  }
  function getFilteredTasks() {
    const fp = document.getElementById('filter-product').value;
    const fc = document.getElementById('filter-country').value;
    const fe = document.getElementById('filter-event').value;
    const fs = document.getElementById('filter-status').value;
    const q = document.getElementById('search-input').value.trim().toLowerCase();
    return activeTasks().filter(t => {
      if (fp && t.product !== fp) return false;
      if (fc && t.country !== fc) return false;
      if (fe && t.event !== fe) return false;
      if (fs === 'pending' && t.done) return false;
      if (fs === 'done' && !t.done) return false;
      if (q && !(t.goal + ' ' + (t.account || '') + ' ' + (t.accountId || '')).toLowerCase().includes(q)) return false;
      return true;
    });
  }
  // 排序：事件类型（UAC2.5 在前）→ 国家（设置顺序）→ 目标 → 账户（ALL 在 PT 前）
  function taskCompare(a, b) {
    const e = EVENTS.indexOf(a.event) - EVENTS.indexOf(b.event);
    if (e) return e;
    const c = store.settings.countries.indexOf(a.country) - store.settings.countries.indexOf(b.country);
    if (c) return c;
    const g = String(a.goal || '').localeCompare(String(b.goal || ''), undefined, { numeric: true });
    if (g) return g;
    const accs = store.settings.accounts[a.product] || [];
    const ai = accs.findIndex(x => x.name === a.account);
    const bi = accs.findIndex(x => x.name === b.account);
    if (ai !== bi) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    return (a.seq || 1) - (b.seq || 1);
  }
  // 取任务账户的新/旧类型：优先用生成时写入的 accountType，旧任务缺失时按账户名回查配置
  function accountTypeOf(t) {
    if (t.accountType === 'new' || t.accountType === 'old') return t.accountType;
    const acc = (store.settings.accounts[t.product] || []).find(a => a.name === t.account);
    return acc ? acc.type : '';
  }
  function renderList() {
    const tasks = activeTasks();
    const card = document.getElementById('list-card');
    card.hidden = tasks.length === 0;
    if (!tasks.length) {
      // 清空 tbody，避免删除产品/清空本日后 DOM 残留旧任务行
      document.getElementById('task-tbody').innerHTML = '';
      return;
    }
    const filtered = getFilteredTasks();
    document.getElementById('filter-count').textContent = `显示 ${filtered.length} / ${tasks.length}`;
    document.getElementById('empty-state').hidden = filtered.length > 0;

    const groups = {};
    filtered.forEach(t => { (groups[t.product] = groups[t.product] || []).push(t); });
    let html = '';
    store.settings.products.forEach(p => {
      if (!groups[p]) return;
      const sorted = groups[p].slice().sort(taskCompare);
      html += `<tr class="group-label"><td colspan="9">${esc(p)} · ${sorted.length} 条</td></tr>`;
      let lastEvent = null;
      sorted.forEach(t => {
        if (t.event !== lastEvent) {
          const count = sorted.filter(x => x.event === t.event).length;
          html += `<tr class="event-label"><td colspan="9">${esc(t.event)} · ${count} 条</td></tr>`;
          lastEvent = t.event;
        }
        const evClass = t.event === 'UAC2.5' ? 'badge-uac' : 'badge-roas';
        const ro = readOnly ? 'disabled' : '';
        const accType = accountTypeOf(t);
        const accTypeBadge = accType
          ? `<span class="acc-type ${accType === 'new' ? 'acc-new' : 'acc-old'} list-acc-type" title="${accType === 'new' ? '新账户 (ALL)' : '旧账户 (PT)'}">${accType === 'new' ? '新' : '旧'}</span>`
          : '';
        html += `<tr class="${t.done ? 'done-row' : ''}">
          <td class="col-check"><input type="checkbox" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="标记完成" ${ro} /></td>
          <td class="cell-product">${esc(t.product)}</td>
          <td><span class="badge badge-country">${esc(t.country)}</span></td>
          <td><span class="badge ${evClass}">${esc(t.event)}</span></td>
          <td>${t.goal ? `<span class="badge badge-goal${goalClass(t.goal)}">${esc(displayGoal(t.goal))}</span>` : '<span class="badge-none">—</span>'}</td>
          <td class="account-cell" title="${esc(t.account || '')}">${esc(t.account || '—')}</td>
          <td class="account-id-cell">${esc(t.accountId || '—')}${accTypeBadge}</td>
          <td><span class="status-pill ${t.done ? 'done' : 'pending'}">${t.done ? '已完成' : '待创建'}</span></td>
          <td class="col-del"><button type="button" class="row-del" data-id="${esc(t.id)}" title="删除此条" ${ro}>×</button></td>
        </tr>`;
      });
    });
    document.getElementById('task-tbody').innerHTML = html;
    updateHeadCheck(filtered);
  }
  function updateHeadCheck(filtered) {
    const head = document.getElementById('head-check');
    const done = filtered.filter(t => t.done).length;
    head.checked = filtered.length > 0 && done === filtered.length;
    head.indeterminate = done > 0 && done < filtered.length;
    head.disabled = readOnly;
  }
  function newFirstAccountPool(accs) {
    const news = accs.filter(a => a.type === 'new');
    const olds = accs.filter(a => a.type === 'old');
    // 先把所有新账户排进池，再补旧账户：N 条会优先分散到不同新账户
    const pool = news.concat(olds);
    return pool.length ? pool : accs.slice();
  }
  function alternatingAccountPool(accs) {
    const news = accs.filter(a => a.type === 'new');
    const olds = accs.filter(a => a.type === 'old');
    const pool = [];
    for (let i = 0; i < Math.max(news.length, olds.length); i++) {
      if (news[i]) pool.push(news[i]);
      if (olds[i]) pool.push(olds[i]);
    }
    return pool.length ? pool : accs.slice();
  }
  function goalsForEvent(e) {
    return eventConfig(e).needGoals ? (draft.goals.length ? draft.goals : ['']) : [''];
  }
  function pushTask(tasks, known, task) {
    if (known.has(task.id)) return false;
    known.add(task.id);
    tasks.push(task);
    return true;
  }
  function generateTasks() {
    if (!draft.products.length) { toast('请至少选择 1 个产品'); return; }
    if (!draft.countries.length) { toast('请至少选择 1 个国家'); return; }
    if (!draft.events.length) { toast('请至少选择 1 个事件类型'); return; }
    if (draft.events.some(e => eventConfig(e).needGoals) && !draft.goals.length) { toast('ROAS 需要至少 1 个目标'); return; }
    const accountDefs = draft.addMode === 'account' ? selectedAccountDefs() : [];
    if (draft.addMode === 'account' && !accountDefs.length) { toast('请至少选择 1 个账户'); return; }
    if (draft.addMode === 'product') {
      const noAcc = draft.products.filter(p => !(store.settings.accounts[p] || []).length);
      if (noAcc.length) { toast(`${noAcc.join('/')} 未配置账户，请到设置页添加`); return; }
    }
    const existingTotal = ((store.dates[currentDate] && store.dates[currentDate].tasks) || []).length;
    const projected = existingTotal + previewCount();
    if (projected > 2000) { toast(`预计新增后共 ${projected} 条，超过 2000 条上限，请缩小选择范围`); return; }

    // 记录追加前的完整快照，供「撤回添加」恢复（含摘要与各类已添加标记）
    // 只在确实有新增时才入栈：重复追加不应抹掉上一次有效追加的撤回点
    const beforeSnapshot = snapshotDate(currentDate);
    const old = (store.dates[currentDate] && store.dates[currentDate].tasks) || [];
    const known = new Set(old.map(t => t.id));
    const tasks = old.slice();
    let added = 0;

    const addTask = (p, c, e, g, acc, seq) => {
      const id = `${p}|${c}|${e}|${g}|${acc.name}|${seq}`;
      if (pushTask(tasks, known, {
        id, product: p, country: c, event: e, goal: g,
        account: acc.name, accountId: acc.id, accountType: acc.type, seq,
        done: false, doneAt: null
      })) added++;
    };

    if (draft.addMode === 'account') {
      accountDefs.forEach(({ product: p, account: acc }) => {
        draft.countries.forEach(c => {
          draft.events.forEach(e => {
            goalsForEvent(e).forEach(g => {
              for (let i = 1; i <= draft.count; i++) addTask(p, c, e, g, acc, i);
            });
          });
        });
      });
    } else {
      draft.products.forEach(p => {
        const accs = store.settings.accounts[p] || [];
        const strategy = eventConfig(draft.events[0] || '').accountStrategy;
        const pool = strategy === 'alternating' ? alternatingAccountPool(accs) : newFirstAccountPool(accs);
        draft.countries.forEach(c => {
          draft.events.forEach(e => {
            const goals = goalsForEvent(e);
            if (eventConfig(e).accountStrategy === 'alternating') {
              // ROAS：每个目标各建 N 条，账户新旧交替；沿用旧 have 逻辑避免重复追加
              const have = {};
              old.forEach(t => {
                if (t.product !== p || t.country !== c || t.event !== e) return;
                const parts = String(t.id).split('|');
                const k = parts.length >= 5
                  ? parts.slice(0, 5).join('|')
                  : `${p}|${c}|${e}|${t.goal || ''}|${t.account || ''}`;
                have[k] = (have[k] || 0) + 1;
              });
              goals.forEach(g => {
                for (let i = 0; i < draft.count; i++) {
                  const acc = pool[i % pool.length];
                  const key = `${p}|${c}|${e}|${g}|${acc.name}`;
                  if (have[key]) { have[key]--; continue; }
                  let seq = 1;
                  while (known.has(`${key}|${seq}`)) seq++;
                  addTask(p, c, e, g, acc, seq);
                }
              });
            } else {
              // UAC/通用新事件：产品×国家共 N 条，优先分给不同新账户，新账户不够再用旧账户
              goals.forEach(g => {
                const used = {};
                for (let i = 0; i < draft.count; i++) {
                  const acc = pool[i % pool.length];
                  const base = `${p}|${c}|${e}|${g}|${acc.name}`;
                  const seq = (used[base] || 0) + 1;
                  used[base] = seq;
                  addTask(p, c, e, g, acc, seq);
                }
              });
            }
          });
        });
      });
    }

    if (added > 0) pushUndo(beforeSnapshot);
    // 保留当天其它字段（受限记录 / 日报等），避免被覆盖
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    rec.draft = JSON.parse(JSON.stringify(draft));
    rec.tasks = tasks;
    if (added > 0) pushSummaryLog(currentDate, describeDraft(draft), added);
    store.lastDraft = JSON.parse(JSON.stringify(draft));
    save();
    renderConfig();
    renderOverview();
    renderList();
    renderHistory();
    renderUacGapAlert();
    updateStorageHint();
    syncUndoButtons();
    toast(added ? `新增 ${added} 条，当前共 ${tasks.length} 条` : '没有新增项，这些 campaign 已存在；仍可继续撤回之前的追加');
  }
  // 操作前快照：统一记录日期数据，覆盖添加 / 勾选 / 删除 / 清空
  function snapshotDate(date) {
    const rec = store.dates[date] || {};
    return {
      date,
      tasks: JSON.parse(JSON.stringify(rec.tasks || [])),
      summaryLog: JSON.parse(JSON.stringify(rec.summaryLog || [])),
      ruleInput: JSON.parse(JSON.stringify(rec.ruleInput || {})),
      coverAdded: JSON.parse(JSON.stringify(rec.coverAdded || {})),
      gapAdded: JSON.parse(JSON.stringify(rec.gapAdded || {})),
      dailyAdded: JSON.parse(JSON.stringify(rec.dailyAdded || {})),
      addedBrief: JSON.parse(JSON.stringify(rec.addedBrief || {}))
    };
  }
  function pushUndo(snap) {
    undoStack.push(snap);
    if (undoStack.length > 60) undoStack.shift();
  }
  function syncUndoButtons() {
    const disabled = readOnly || undoStack.length === 0;
    ['undo-add', 'gap-undo', 'list-undo', 'rules-undo'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = disabled;
    });
  }
  function undoLastAdd() {
    if (readOnly) { toast('查看模式不能撤回，请点「今天」返回当天'); return; }
    if (!undoStack.length) { toast('没有可撤回的操作'); return; }
    const snap = undoStack.pop();
    if (!store.dates[snap.date] || typeof store.dates[snap.date] !== 'object') store.dates[snap.date] = {};
    const rec = store.dates[snap.date];
    rec.tasks = JSON.parse(JSON.stringify(snap.tasks || []));
    if (Array.isArray(snap.summaryLog)) rec.summaryLog = JSON.parse(JSON.stringify(snap.summaryLog));
    else delete rec.summaryLog;
    ['ruleInput', 'coverAdded', 'gapAdded', 'dailyAdded', 'addedBrief'].forEach(k => {
      if (snap[k] && typeof snap[k] === 'object') rec[k] = JSON.parse(JSON.stringify(snap[k]));
      else delete rec[k];
    });
    save();
    if (snap.date === currentDate) {
      renderConfig(); renderOverview(); renderList(); renderRules();
    }
    renderHistory(); renderUacGapAlert(); updateStorageHint();
    syncUndoButtons();
    toast(undoStack.length ? `已撤回，还可撤回 ${undoStack.length} 步` : '已撤回至最初状态');
  }
  /* ---------------- 规则加量 ---------------- */
  function ruleCfg() {
    if (!store.settings.ruleConfig) store.settings.ruleConfig = normalizeRuleConfig(null, store.settings);
    return store.settings.ruleConfig;
  }
  const COUNTRY_ALIAS = {
    ID: ['ID', '印尼', '印度尼西亚', 'indonesia'], BR: ['BR', '巴西', 'brazil'],
    US: ['US', '美国', 'usa', 'unitedstates'], VN: ['VN', '越南', 'vietnam'],
    TH: ['TH', '泰国', 'thailand']
  };
  function ruleCountries() {
    const cfg = ruleCfg();
    return (Array.isArray(cfg.countries) && cfg.countries.length) ? cfg.countries : WATCH_COUNTRIES.slice();
  }
  // 目标产品唯一数据源：UAC 断更、ROAS 规则1/2 与 3.0 连续未添加共用
  function ruleProducts() { return (store.settings.monitorProducts || []).slice(); }
  // 归一化国家代号/中文名；返回标准代号或 null
  function normalizeCountry(token) {
    const s = String(token == null ? '' : token).trim().toUpperCase().replace(/[\s()（）]/g, '');
    if (!s) return null;
    const keys = Object.keys(COUNTRY_ALIAS);
    for (const c of keys) if (COUNTRY_ALIAS[c].some(a => a.toUpperCase() === s)) return c;
    if (keys.includes(s)) return s;
    return null;
  }
  // 从粘贴内容里找表头行：含「产品/账户 + 至少 2 个国家代号」即视为列定义
  function detectHeader(lines) {
    for (let i = 0; i < Math.min(lines.length, 4); i++) {
      const cells = splitCells(lines[i]);
      const codes = cells.map(normalizeCountry);
      if (codes.filter(Boolean).length >= 2) return { index: i, codes };
    }
    return null;
  }
  function splitCells(line) {
    return String(line || '').trim().split(/[\t,，\s]+/).filter(Boolean);
  }
  // 通用表格解析：返回 { kind: 'product'|'account', data: { key: { code: number } }, invalid: n }
  // 默认列顺序 ID/BR/US/VN/TH；若有表头则按表头映射国家列
  function parseRuleTable(text) {
    const lines = String(text || '').split(/\r?\n/).filter(l => l.trim());
    const header = detectHeader(lines);
    // 表头第一列常是「产品/账号」标签，不对应国家；只取识别出的国家代号按顺序对齐数据列
    const order = header ? header.codes.filter(Boolean) : ['ID', 'BR', 'US', 'VN', 'TH'];
    const start = header ? header.index + 1 : 0;
    const data = { product: {}, account: {} };
    let invalid = 0;
    lines.slice(start).forEach(line => {
      const cells = splitCells(line);
      if (cells.length < 2) return;
      const key = cells[0];
      const nums = cells.slice(1);
      // 首列是产品代号 → product；否则按账户简称/全名 → account（后面在渲染时匹配账户）
      const isProduct = /^[A-Z]{3,6}$/i.test(key) && ruleProducts().some(p => p.toUpperCase() === key.toUpperCase());
      const bucket = isProduct ? data.product : data.account;
      const obj = {};
      let any = false;
      nums.forEach((v, idx) => {
        const code = order[idx];
        if (!code) return;
        const n = Number(String(v).replace(/[%％]/g, '').trim());
        if (v !== '' && Number.isFinite(n)) { obj[code] = n; any = true; }
        else if (v !== '' && !/^[-—/]$/.test(v)) invalid++;
      });
      if (any) {
        const k = isProduct ? key.toUpperCase() : key;
        bucket[k] = Object.assign(bucket[k] || {}, obj);
      }
    });
    return { data, invalid, hadHeader: !!header };
  }
  // 规则视图用的全部产品（点亮矩阵铺开所有产品，不只负责产品）
  function allRuleProducts() {
    return (store.settings.products || []).slice();
  }
  const isTargetProduct = (p) => ruleProducts().includes(p);
  // 单张点亮表：格子可手动点亮（ROI>50%），同时按粘贴的 3.0 条数自动给 <阈值 的格子标色
  function renderRuleGrid() {
    const wrap = document.getElementById('rules-lit-grid');
    if (!wrap) return;
    const input = ruleInputOf();
    const cfg = ruleCfg();
    const countries = ruleCountries();
    const products = allRuleProducts();
    if (!products.length) { wrap.innerHTML = '<p class="rules-empty">没有可用产品</p>'; return; }
    let html = '<table class="rules-grid-table"><thead><tr><th>产品</th>' +
      countries.map(c => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>';
    products.forEach(p => {
      const target = isTargetProduct(p);
      html += `<tr><th title="${target ? '目标产品：加3.0+UAC' : '非目标产品：只加UAC'}">${esc(p)}${target ? '' : '<span class="non-target-mark" title="非目标产品">·UAC</span>'}</th>`;
      countries.forEach(c => {
        const key = p + '|' + c;
        const cell = input.lit[key];
        const on = !!(cell && cell.on);
        const uac = cell && cell.uac ? cell.uac : 2;
        const cnt = target ? input.counts[key] : undefined;
        const hasCnt = Number.isFinite(Number(cnt)) && cnt !== '' && cnt != null;
        const low = hasCnt && Number(cnt) < cfg.minCount;
        const label = on ? '+' + uac : (low ? String(cnt) : '○');
        const tips = [];
        if (low) tips.push(`3.0 现有 ${cnt} 条 < ${cfg.minCount}（规则1）`);
        else if (hasCnt) tips.push(`3.0 现有 ${cnt} 条`);
        tips.push(on ? `已点亮，UAC +${uac} 条（点此改或取消）` : '点此点亮 = ROI 超 50%');
        html += `<td><button type="button" class="lit-cell ${low ? 'lit-low' : ''} ${on ? 'lit-on' : ''} ${on ? 'lit-uac-' + uac : ''}" data-kind="lit" data-key="${esc(key)}" title="${esc(tips.join('；'))}">${esc(label)}</button></td>`;
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }

  // 解析粘贴的 3.0 条数表并给对应格子标色
  function fillRuleFromPaste() {
    if (readOnly) { toast('历史日期只读，无法解析'); return; }
    const ta = document.getElementById('rules-counts-text');
    const text = ta ? ta.value : '';
    if (!text.trim()) { toast('请先粘贴表格内容'); return; }
    const parsed = parseRuleTable(text);
    const input = ruleInputOf();
    const cfg = ruleCfg();
    const countries = ruleCountries();
    let filled = 0, low = 0;
    Object.keys(parsed.data.product).forEach(token => {
      const p = ruleProducts().find(x => x.toUpperCase() === token.toUpperCase());
      if (!p) return;
      const vals = parsed.data.product[token];
      Object.keys(vals).forEach(c => {
        if (!countries.includes(c)) return;
        const key = p + '|' + c;
        input.counts[key] = vals[c];
        filled++;
        if (Number(vals[c]) < cfg.minCount) low++;
      });
    });
    save();
    renderRuleGrid();
    updateRulesPreview();
    const box = document.getElementById('rules-paste-box');
    const toggle = document.getElementById('rules-paste-toggle');
    if (box) box.hidden = true;
    if (toggle) toggle.textContent = '粘贴 3.0 数量';
    toast(filled ? `已识别 ${filled} 格，其中 ${low} 格条数 < ${cfg.minCount} 已标色${parsed.invalid ? `（${parsed.invalid} 格无法识别已跳过）` : ''}` : '没识别到有效数据，请检查列顺序');
  }
  // 点亮格子：打开小弹窗选 UAC 条数（1/2）或取消点亮
  let litPicker = null;
  function openLitPicker(key, anchor) {
    const input = ruleInputOf();
    if (readOnly) { toast('历史日期只读，无法点亮'); return; }
    closeLitPicker(); // 同一时刻只保留一个弹窗，点别的格子时替换旧的
    const cell = input.lit[key];
    const on = !!(cell && cell.on);
    const cur = cell && cell.uac ? cell.uac : 2;
    const close = () => { litPicker = null; document.getElementById('lit-picker')?.remove(); };
    const box = document.createElement('div');
    box.id = 'lit-picker';
    box.className = 'lit-picker';
    const [p, c] = key.split('|');
    box.innerHTML = `<div class="lit-picker-title">${esc(p)} · ${esc(c)}</div>
      <div class="lit-picker-row">
        <button type="button" class="lit-opt ${on && cur === 1 ? 'active' : ''}" data-uac="1">1 条<span class="lit-opt-uac">UAC</span></button>
        <button type="button" class="lit-opt ${on && cur === 2 ? 'active' : ''}" data-uac="2">2 条<span class="lit-opt-uac">UAC</span></button>
      </div>
      ${on ? '<button type="button" class="lit-cancel" id="lit-off">取消点亮</button>' : ''}`;
    document.body.appendChild(box);
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - box.offsetWidth - 8));
      // fixed 定位用视口坐标，不加 scrollY；下方放不下则翻到格子上方
      const below = r.bottom + 6;
      const top = below + box.offsetHeight > window.innerHeight - 8
        ? Math.max(8, r.top - box.offsetHeight - 6)
        : below;
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    }
    litPicker = { key, close };
    box.addEventListener('click', e => {
      const opt = e.target.closest('.lit-opt');
      if (opt) {
        const uac = Number(opt.dataset.uac);
        const inp = ruleInputOf();
        inp.lit[key] = { on: true, uac };
        save(); close(); renderRuleGrid(); updateRulesPreview();
        toast(`${p} · ${c} 已点亮，UAC +${uac} 条`);
        return;
      }
      if (e.target.closest('#lit-off')) {
        const inp = ruleInputOf();
        delete inp.lit[key];
        save(); close(); renderRuleGrid(); updateRulesPreview();
        toast(`已取消 ${p} · ${c} 点亮`);
      }
    });
  }
  function closeLitPicker() { if (litPicker) litPicker.close(); }

  // 规则说明弹窗
  function openRuleInfo(ruleType) {
    const info = RULE_INFO[ruleType];
    if (!info) return;
    const old = document.getElementById('rule-info-pop');
    if (old) old.remove();
    const box = document.createElement('div');
    box.id = 'rule-info-pop';
    box.className = 'rule-info-pop';
    box.innerHTML = `<div class="rule-info-title">${esc(info.name)} · ${esc(info.title)}</div>
      <div class="rule-info-desc">${esc(info.desc)}</div>
      <button type="button" class="rule-info-close" id="rule-info-close">知道了</button>`;
    document.body.appendChild(box);
    box.addEventListener('click', e => { if (e.target.closest('#rule-info-close') || e.target === box) box.remove(); });
  }
  // 建议清单遵循的三条规则；3.0 连续7天未添加、断更/每日补建走「待补提醒」独立面板
  const RULE_INFO = {
    r1: { name: '规则1', title: 'ROAS3.0 条数不足', desc: '目标产品某国家的 3.0 campaign 条数少于阈值（默认 5 条）时，补加到设定的条数（默认 2 条）。以产品为单位新增，优先用新账号搭建，多条时新旧交替；ID 用 GOAL-90，其余国家用 70/80。' },
    r2: { name: '规则2', title: '点亮 → ROAS3.0 +1', desc: '点亮某产品×国家（代表该国 ROI 超 50%）且该产品是目标产品时，加 1 条 ROAS3.0，优先新账号。如果该产品国家同时命中规则1，则按规则1加 2 条，不叠加。非目标产品点亮只触发规则3、不加 3.0。' },
    r3: { name: '规则3', title: '点亮 → UAC2.5', desc: '点亮的产品×国家，该产品下每个账户加 UAC2.5，条数由你点亮时选的 1 或 2 决定。UAC 作用于所有产品（不限目标产品）。' }
  };
  // 底部可展开的规则列表
  function renderRuleDoc() {
    const el = document.getElementById('rules-doc-list');
    if (!el) return;
    const cfg = ruleCfg();
    const descOf = (r) => r.desc
      .replace(/默认 5 条/, `默认 ${cfg.minCount} 条`)
      .replace(/默认 2 条/, `默认 ${cfg.rule1Count} 条`);
    el.innerHTML = Object.keys(RULE_INFO).map(k => {
      const r = RULE_INFO[k];
      return `<details class="rules-doc-item"><summary><span class="doc-rule-tag sug-rule ${k === 'r3' ? 'tag-uac' : 'tag-roas'}">${esc(r.name)}</span> ${esc(r.title)}</summary><p>${esc(descOf(r))}</p></details>`;
    }).join('');
  }
  // 规则引擎：按规则1-3生成建议清单（规则4在「待补提醒」面板独立提醒）
  function generateRuleSuggestions() {
    if (readOnly) { toast('历史日期只读，无法生成建议'); return; }
    const input = ruleInputOf();
    const cfg = ruleCfg();
    const target = ruleProducts();
    if (!target.length) { toast('没有可用的目标产品'); return; }
    const countries = ruleCountries();
    const suggestions = [];
    const seen = new Set();
    // 当天任务里已经有的 campaign 直接不进建议清单，避免重复勾选/重复添加
    const existingIds = new Set(((store.dates[currentDate] && store.dates[currentDate].tasks) || []).map(t => t.id));
    const addSug = (s) => {
      if (suggestions.length >= 1000) return;
      const id = [s.product, s.country, s.event, s.goal, s.account, s.seq].join('|');
      if (seen.has(id) || existingIds.has(id)) return;
      seen.add(id);
      suggestions.push(Object.assign({ id, checked: true, added: false }, s));
    };
    const goalsFor = (c) => c === 'ID' ? [cfg.goalID] : [cfg.goalA, cfg.goalB];
    const used = {};
    // 续号要避开今日清单已有 id 与本轮已生成 id，避免已有 seq=1 时漏建议 seq=2
    const nextSeq = (p, c, e, g, accName) => {
      const key = [p, c, e, g, accName].join('|');
      let seq = (used[key] || 0) + 1;
      while (seen.has(`${key}|${seq}`) || existingIds.has(`${key}|${seq}`)) seq++;
      used[key] = seq;
      return seq;
    };

    // 规则1/2/3：目标产品看条数+点亮；非目标产品只看点亮
    allRuleProducts().forEach(p => {
      const isTarget = isTargetProduct(p);
      const accs = (store.settings.accounts[p] || []);
      const pool = newFirstAccountPool(accs);
      const litCountries = countries.filter(c => {
        const cell = input.lit[p + '|' + c];
        return !!(cell && cell.on);
      });
      countries.forEach(c => {
        const cell = input.lit[p + '|' + c];
        const lit = !!(cell && cell.on);
        const uacN = cell && cell.uac === 1 ? 1 : 2;
        const cnt = input.counts[p + '|' + c];
        const low = isTarget && Number.isFinite(Number(cnt)) && Number(cnt) < cfg.minCount;

        // 规则1（仅目标产品）：条数不足 → 加 N 条，优先新账号交替，目标按国家
        if (low && pool.length) {
          for (let i = 0; i < cfg.rule1Count; i++) {
            const acc = pool[i % pool.length];
            const goals = goalsFor(c);
            const g = goals[i % goals.length];
            addSug({
              rule: '规则1', ruleType: 'r1',
              product: p, country: c, event: 'ROAS3.0', goal: g,
              account: acc.name, accountId: acc.id, accountType: acc.type,
              seq: nextSeq(p, c, 'ROAS3.0', g, acc.name),
              reason: `3.0 现有 ${cnt} 条 < ${cfg.minCount}，加 ${cfg.rule1Count} 条（优先新账号，多账号交替）`
            });
          }
        } else if (isTarget && lit && pool.length) {
          // 规则2（仅目标产品，且未命中规则1）：点亮 → 加 1 条 ROAS3.0，优先新账号
          const acc = pool[0];
          const g = goalsFor(c)[0];
          for (let i = 0; i < cfg.rule2Count; i++) {
            addSug({
              rule: '规则2', ruleType: 'r2',
              product: p, country: c, event: 'ROAS3.0', goal: g,
              account: acc.name, accountId: acc.id, accountType: acc.type,
              seq: nextSeq(p, c, 'ROAS3.0', g, acc.name),
              reason: `点亮（ROI>50%）→ 优先新账号加 ${cfg.rule2Count} 条 3.0`
            });
          }
        }

        // 规则3（所有产品）：点亮 → 该产品每个账户加 UAC2.5，条数由点亮时选
        if (lit) {
          accs.forEach(acc => {
            for (let i = 0; i < uacN; i++) {
              addSug({
                rule: '规则3', ruleType: 'r3',
                product: p, country: c, event: 'UAC2.5', goal: '',
                account: acc.name, accountId: acc.id, accountType: acc.type,
                seq: nextSeq(p, c, 'UAC2.5', '', acc.name),
                reason: `点亮（ROI>50%）→ 该账户 UAC +${uacN} 条${isTarget ? '' : '（非目标产品，只加 UAC）'}`
              });
            }
          });
        }
      });
    });

    input.suggestions = suggestions;
    input.generated = true;
    input.parsedAt = new Date().toISOString();
    save();
    renderRuleSuggestions();
    toast(suggestions.length ? `已生成 ${suggestions.length} 条建议，勾选后可一键添加` : '没有符合规则的条目');
  }

  function ruleStatParts() {
    const input = ruleInputOf();
    const out = { all: 0, r1: 0, r2: 0, r3: 0, checked: 0 };
    input.suggestions.forEach(s => {
      out.all++;
      if (out[s.ruleType] != null) out[s.ruleType]++;
      if (s.checked && !s.added && !s.existed) out.checked++;
    });
    return out;
  }
  function renderRuleSuggestions() {
    const card = document.getElementById('rules-suggest-card');
    const tbody = document.getElementById('rules-tbody');
    if (!card || !tbody) return;
    const input = ruleInputOf();
    const list = input.suggestions;
    card.hidden = !input.generated;
    const stat = ruleStatParts();
    const statEl = document.getElementById('rules-stat');
    if (statEl) statEl.innerHTML = input.generated ? `共 <strong>${stat.all}</strong> 条` : '';
    if (!input.generated) { tbody.innerHTML = ''; return; }
    const accOf = (s) => (store.settings.accounts[s.product] || []).find(a => a.name === s.account);
    const accLabel = (s) => {
      const acc = accOf(s);
      return acc ? esc(accountShortLabel(s.product, acc).replace(/[（(].*?[）)]/g, '')) : esc(s.account);
    };
    tbody.innerHTML = list.map((s, i) => {
      const isUac = s.event === 'UAC2.5';
      const cls = isUac ? 'sug-uac' : 'sug-roas';
      const badge = isUac ? 'tag-uac' : 'tag-roas';
      const info = RULE_INFO[s.ruleType] || { name: s.rule };
      const acc = accOf(s);
      const accType = s.accountType || (acc && acc.type) || '';
      const typeBadge = accType
        ? `<span class="acc-type ${accType === 'new' ? 'acc-new' : 'acc-old'}" title="${accType === 'new' ? '新账户 (ALL)' : '旧账户 (PT)'}">${accType === 'new' ? '新' : '旧'}</span>`
        : '—';
      const done = !!(s.added || s.existed);
      const doneTip = s.existed && !s.added ? '今日清单中已存在，无需重复添加' : '已添加到今日清单';
      return `<tr class="${cls} ${done ? 'sug-added' : ''}">
        <td class="col-check"><input type="checkbox" class="sug-check" data-index="${i}" ${s.checked && !done ? 'checked' : ''} ${done || readOnly ? 'disabled' : ''} /></td>
        <td><button type="button" class="sug-rule ${badge} rule-info-btn" data-rule="${esc(s.ruleType || 'r1')}" title="点开看规则说明">${esc(info.name)}</button></td>
        <td><strong>${esc(s.product)}</strong></td>
        <td>${esc(s.country)}</td>
        <td><span class="sug-event ${s.event === 'UAC2.5' ? 'ev-uac' : 'ev-roas'}">${esc(s.event)}</span></td>
        <td>${s.goal ? `<span class="${goalClass(s.goal)}">${esc(displayGoal(s.goal))}</span>` : '—'}</td>
        <td class="account-cell" title="${esc(s.account)}">${accLabel(s)}${done ? ` <span class="sug-done" title="${doneTip}">已添加</span>` : ''}</td>
        <td class="account-id-cell">${esc(s.accountId || (acc && acc.id) || '—')}</td>
        <td>${typeBadge}</td>
      </tr>`;
    }).join('');
    const head = document.getElementById('rules-head-check');
    if (head) head.checked = stat.all > 0 && stat.checked === stat.all;
    updateRulesPreview();
  }
  function updateRulesPreview() {
    const addEl = document.getElementById('rules-add-preview');
    const addBtn = document.getElementById('rules-add');
    const stat = ruleStatParts();
    if (addEl) addEl.textContent = stat.checked ? `本次添加 ${stat.checked} 条` : '';
    if (addBtn) addBtn.disabled = readOnly || stat.checked === 0;
    syncUndoButtons();
  }
  function setAllRuleSuggestions(checked) {
    const input = ruleInputOf();
    input.suggestions.forEach(s => { if (!s.added && !s.existed) s.checked = checked; });
    save();
    renderRuleSuggestions();
  }
  // 一键添加：把勾选建议写入今日任务，沿用去重/撤回/摘要
  function addRuleSuggestions() {
    if (readOnly) { toast('历史日期只读，无法添加'); return; }
    const input = ruleInputOf();
    const chosen = input.suggestions.filter(s => s.checked && !s.added);
    if (!chosen.length) { toast('请至少勾选 1 条建议'); return; }
    const noAcc = [...new Set(chosen.filter(s => !(store.settings.accounts[s.product] || []).some(a => a.name === s.account)).map(s => s.product))];
    if (noAcc.length) { toast(`${noAcc.join('/')} 账户配置已变更，请到设置页核对`); return; }
    if (chosen.length > 1000) { toast('单次最多添加 1000 条，请分批操作'); return; }
    const oldTotal = ((store.dates[currentDate] && store.dates[currentDate].tasks) || []).length;
    if (oldTotal + chosen.length > 2000) { toast('当天清单将超过 2000 条上限，请分批操作'); return; }

    const beforeSnapshot = snapshotDate(currentDate);
    const old = (store.dates[currentDate] && store.dates[currentDate].tasks) || [];
    const known = new Set(old.map(t => t.id));
    const tasks = old.slice();
    let added = 0, existed = 0;
    chosen.forEach(s => {
      const id = [s.product, s.country, s.event, s.goal, s.account, s.seq].join('|');
      const acc = (store.settings.accounts[s.product] || []).find(a => a.name === s.account) || { name: s.account, id: s.accountId, type: s.accountType };
      if (pushTask(tasks, known, {
        id, product: s.product, country: s.country, event: s.event, goal: s.goal,
        account: acc.name, accountId: acc.id, accountType: acc.type, seq: s.seq,
        done: false, doneAt: null
      })) {
        added++;
        s.added = true;
        s.checked = false;
      } else {
        existed++;
        s.existed = true;
        s.checked = false;
      }
    });
    if (added > 0) {
      pushUndo(beforeSnapshot);
      const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
      rec.tasks = tasks;
      const byRule = { r1: 0, r2: 0, r3: 0 };
      chosen.forEach(s => { if (s.added && byRule[s.ruleType] != null) byRule[s.ruleType]++; });
      const bits = [];
      Object.keys(byRule).forEach(k => { if (byRule[k]) bits.push(`规则${k.slice(1)} ${byRule[k]}`); });
      pushSummaryLog(currentDate, `规则加量 · ${bits.join(' / ')}`, added);
    }
    save();
    renderRuleSuggestions();
    renderConfig(); renderOverview(); renderList(); renderHistory(); renderUacGapAlert();
    updateStorageHint();
    syncUndoButtons();
    toast(added
      ? (existed ? `已添加 ${added} 条，另有 ${existed} 条已存在并标为已添加` : `已添加 ${added} 条 campaign`)
      : `这些 campaign 已存在，已标为已添加（共 ${existed} 条）`);
  }
  function clearRuleInput() {
    if (readOnly) { toast('历史日期只读，无法清空'); return; }
    if (!window.confirm('清空本日录入数据与建议清单？（不影响已添加到清单的 campaign）')) return;
    const input = emptyRuleInput();
    store.dates[currentDate] = store.dates[currentDate] || {};
    store.dates[currentDate].ruleInput = input;
    const countsTa = document.getElementById('rules-counts-text');
    if (countsTa) countsTa.value = '';
    closeLitPicker();
    save();
    renderRuleGrid();
    renderRuleSuggestions();
    updateRulesPreview();
    toast('录入已清空');
  }
  function renderRules() {
    const input = ruleInputOf();
    renderRuleDoc();
    renderRuleGrid();
    renderRuleSuggestions();
    updateRulesPreview();
    // 版本自检：点亮表容器存在但没渲染出格子 → 说明加载了旧版 JS，提示强制刷新
    const litWrap = document.getElementById('rules-lit-grid');
    const warn = document.getElementById('version-warn');
    if (warn) warn.hidden = !(litWrap && litWrap.querySelector('table') && !litWrap.querySelector('.lit-cell'));
    const ids = ['rules-prev', 'rules-today', 'rules-date-picker', 'rules-clear-input', 'rules-paste-toggle', 'rules-parse-counts',
      'rules-generate', 'rules-check-all', 'rules-uncheck-all', 'rules-add'];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = readOnly;
    });
    const picker = document.getElementById('rules-date-picker');
    if (picker) { picker.max = todayStr(); picker.value = currentDate; }
    const banner = document.getElementById('rules-readonly');
    if (banner) banner.hidden = !readOnly;
    const hint = document.getElementById('rules-input-readonly-hint');
    if (hint) hint.hidden = !readOnly;
    document.querySelectorAll('.lit-cell').forEach(el => { el.disabled = readOnly; });
    if (readOnly) {
      closeLitPicker();
      const box = document.getElementById('rules-paste-box');
      if (box) box.hidden = true;
    }
  }

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCSV() {
    const rows = getFilteredTasks();
    if (!rows.length) { toast('当前没有可导出的记录'); return; }
    const header = ['日期', '产品', '国家', '事件类型', '目标', '账户', '账户ID', '状态'];
    const lines = [header].concat(rows.map(t => [
      currentDate, t.product, t.country, t.event, displayGoal(t.goal),
      t.account || '', t.accountId || '',
      t.done ? '已完成' : '待创建'
    ]));
    const csv = '\ufeff' + lines.map(r => r.map(csvCell).join(',')).join('\r\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `TakeItEasy_list_${currentDate}.csv`);
    toast('CSV 已导出');
  }

  /* ---------------- 历史 ---------------- */
  // 日报同款单组描述：ROAS3.0 → 目标 + 创建条数；UAC2.5 → 账户数 × 每账户条数
  function formatTaskGroup(cts) {
    const roas = cts.filter(t => t.event === 'ROAS3.0');
    const uac = cts.filter(t => t.event === 'UAC2.5');
    const parts = [];
    if (roas.length) {
      const targets = [...new Set(roas.map(t => displayGoal(t.goal)).filter(Boolean))]
        .sort((a, b) => parseFloat(a) - parseFloat(b));
      parts.push(`ROAS3.0+${roas.length}` + (targets.length ? ` G${targets.join('/')}` : ''));
    }
    if (uac.length) {
      const accounts = [...new Set(uac.map(t => t.account).filter(Boolean))];
      const perAccount = Math.max.apply(null, uac.map(t => Number(t.seq) || 1));
      parts.push(`UAC2.5+${accounts.length}*${perAccount}`);
    }
    return parts.join('、');
  }
  // 把一键添加的任务按日报口径合并相同配置的国家：ID/BR/US/VN/TH (UAC2.5+1*1)
  function formatAddedTasks(tasks) {
    const byCountry = {};
    tasks.forEach(t => { (byCountry[t.country] = byCountry[t.country] || []).push(t); });
    const groups = {};
    const order = [];
    store.settings.countries.forEach(c => {
      if (!byCountry[c]) return;
      const desc = formatTaskGroup(byCountry[c]);
      if (!groups[desc]) { groups[desc] = []; order.push(desc); }
      groups[desc].push(c);
    });
    return order.map(desc => `${groups[desc].join('/')} (${desc})`).join('、');
  }
  function recordAddedBrief(rec, product, event, tasks) {
    const text = formatAddedTasks(tasks);
    if (!text) return;
    rec.addedBrief = Object.assign({}, rec.addedBrief);
    const key = `${product}|${event}`;
    rec.addedBrief[key] = rec.addedBrief[key] ? `${rec.addedBrief[key]}；${text}` : text;
  }
  // 生成某天日报：按产品分类，相同配置的国家合并成一行（参照用户既有格式）
  function buildReportText(date) {
    const done = activeTasks(date).filter(t => t.done);
    const [y, m, d] = date.split('-').map(Number);
    const countryOrder = store.settings.countries;
    const r = ensureRes(date);
    const extra = r.reportExtra || {};
    const hasExtraText = !!(extra.text && String(extra.text).trim());
    // 固定框架（日期 + 本月工作天数）始终显示；待办勾选仍不写入日报文本
    const lines = [`${m}月${d}日`];
    if (r.pathChecked) lines.push('path已自检');
    if (done.length) lines.push('工作内容：');

    store.settings.products.forEach(p => {
      const pTasks = done.filter(t => t.product === p);
      if (!pTasks.length) return;
      const byCountry = {};
      pTasks.forEach(t => { (byCountry[t.country] = byCountry[t.country] || []).push(t); });

      const groups = [];
      const sigMap = {};
      const addGroup = (sig, desc, country) => {
        if (!sigMap[sig]) {
          sigMap[sig] = { sig, desc, order: groups.length, countries: [] };
          groups.push(sigMap[sig]);
        }
        sigMap[sig].countries.push(country);
      };

      countryOrder.forEach(c => {
        const cts = byCountry[c];
        if (!cts) return;
        const roas = cts.filter(t => t.event === 'ROAS3.0');
        if (roas.length) {
          const targets = [...new Set(roas.map(t => displayGoal(t.goal)).filter(Boolean))]
            .sort((a, b) => parseFloat(a) - parseFloat(b));
          const accounts = [...new Set(roas.map(t => t.account).filter(Boolean))];
          addGroup('R|' + targets.join(',') + '|' + accounts.length + '|' + roas.length,
            formatTaskGroup(roas), c);
        }
        const uac = cts.filter(t => t.event === 'UAC2.5');
        if (uac.length) {
          const accounts = [...new Set(uac.map(t => t.account).filter(Boolean))];
          const perAccount = Math.max.apply(null, uac.map(t => Number(t.seq) || 1));
          addGroup('U|' + accounts.length + '|' + perAccount,
            formatTaskGroup(uac), c);
        }
      });

      if (!groups.length) return;
      groups.sort((a, b) => {
        const ar = a.sig[0] === 'R' ? 0 : 1;
        const br = b.sig[0] === 'R' ? 0 : 1;
        return ar - br || a.order - b.order;
      });
      const indent = ' '.repeat(p.length + 3);
      groups.forEach((g, i) => {
        lines.push(`${i === 0 ? p + '： ' : indent}${g.countries.join('/')} (${g.desc})`);
      });
    });

    // 受限处理板块
    const suffix = autoSuffix(date);
    if (r.items.length || (suffix && suffix.trim())) {
      lines.push('');
      lines.push('受限处理：');
      if (suffix && suffix.trim()) lines.push(`处理过的已命名"${suffix}"`);
      r.items.forEach(it => lines.push(`${it.label}:共${it.groups}组`));
    }

    // 自由文本补充（按日期存）；待办勾选仅作界面提醒，不写入日报
    if (hasExtraText) { lines.push(''); lines.push(String(extra.text).trim()); }

    // 本月工作天数：按日历工作日推算（每月重新从1数，基准可校正节假日）
    lines.push('');
    lines.push(`本月工作天数：${workdayCount(date)}天`);
    return lines.join('\n');
  }
  // 人话描述当前配置：按「产品 - 国家 - 事件 - 条数」聚合，实时展示在预计新增下方
  function describeDraft() {
    const d = arguments[0] || draft;
    const countries = (d.countries || []).join('/');
    if (!countries || !d.events || !d.events.length) return '';
    const count = Number(d.count != null ? d.count : 1);
    const bits = d.events.map(e => {
      const cfg = eventConfig(e);
      if (!cfg.needGoals) return `${cfg.label} - ${d.addMode === 'account' ? '每账户' : '每产品×国家'}${count}条`;
      return `${cfg.label} - G${(d.goals || []).map(displayGoal).join('/')} ×${count}条`;
    });
    if (d.addMode === 'account') {
      const accounts = accountDefsFor(d).map(x => `${x.product}:${x.account.name}`).join('/');
      return `${accounts || '账户'} - ${countries} - ${bits.join(' + ')}`;
    }
    const prods = (d.products || []).join('/');
    return `${prods} - ${countries} - ${bits.join(' + ')}`;
  }
  // 已添加配置摘要：按日期存 localStorage，最新一条排最上面
  function getSummaryLog(dateStr) {
    const rec = store.dates[dateStr || currentDate];
    return rec && Array.isArray(rec.summaryLog) ? rec.summaryLog : [];
  }
  function pushSummaryLog(dateStr, text, added) {
    if (!text || !added) return;
    const rec = store.dates[dateStr || currentDate] || (store.dates[dateStr || currentDate] = {});
    const log = Array.isArray(rec.summaryLog) ? rec.summaryLog.slice() : [];
    log.unshift({ text, added });
    rec.summaryLog = log;
  }
  // 删除任务时按剩余条数递减摘要：从最新一条开始扣，扣到 0 则移除该条
  function decrementSummaryLog(dateStr, n) {
    if (!n) return;
    const date = dateStr || currentDate;
    const rec = store.dates[date];
    if (!rec || !Array.isArray(rec.summaryLog)) return;
    const log = rec.summaryLog.slice();
    let left = n;
    while (left > 0 && log.length) {
      const item = log[0];
      const cur = Math.max(0, Number(item && item.added) || 0);
      if (cur > left) {
        log[0] = Object.assign({}, item, { added: cur - left });
        left = 0;
      } else {
        log.shift(); // 该条已扣完，移除
        left -= cur;
      }
    }
    rec.summaryLog = log;
  }
  // 摘要实时跟随当前配置显示，已添加的摘要向上堆积（最新在上），不再随清单隐藏消失
  function renderConfigSummary() {
    const el = document.getElementById('list-summary');
    if (!el) return;
    const text = describeDraft();
    const cur = document.getElementById('summary-current');
    const stack = document.getElementById('summary-stack');
    if (cur) cur.textContent = text;
    const log = getSummaryLog();
    if (stack) {
      stack.innerHTML = log.map(item => {
        const t = typeof item === 'string' ? item : (item && item.text) || '';
        const n = typeof item === 'string' ? 0 : ((item && item.added) || 0);
        return `<span class="summary-item">${esc(t)}${n ? ` · 新增${n}条` : ''}</span>`;
      }).join('');
      stack.hidden = !log.length;
    }
    const clearBtn = document.getElementById('clear-summary');
    if (clearBtn) { clearBtn.hidden = !log.length; clearBtn.disabled = readOnly; }
    el.hidden = !text && !log.length;
  }
  // 一键清除历史摘要：只清摘要、不动任务；同步清掉撤回栈中该日期的摘要快照，避免撤回后旧摘要复活
  function clearSummaryLog() {
    if (readOnly) return;
    const rec = store.dates[currentDate];
    if (!rec || !Array.isArray(rec.summaryLog) || !rec.summaryLog.length) return;
    delete rec.summaryLog;
    undoStack.forEach(snap => {
      if (snap.date === currentDate) delete snap.summaryLog;
    });
    save();
    renderConfigSummary();
    renderHistory(); updateStorageHint();
    toast('已清除历史摘要，清单不受影响');
  }
  function renderReport(entries) {
    // 三处日期联动：日报日期跟随当前选中日期（搭建页/受限页/日报统一），不允许未来日期
    const input = document.getElementById('report-date');
    const today = todayStr();
    input.max = today;
    input.value = currentDate <= today ? currentDate : today;
    syncReportPath();
    const text = input.value ? buildReportText(input.value) : '';
    document.getElementById('report-text').textContent = text;
  }
  // 日报里的勾选框与补充文本跟随所选日期
  function syncReportPath() {
    const date = document.getElementById('report-date').value;
    const r = date ? ensureRes(date) : null;
    document.getElementById('report-path-checked').checked = !!(r && r.pathChecked);
    const extra = (r && r.reportExtra) || {};
    document.getElementById('report-video-updated').checked = !!extra.videoUpdated;
    document.getElementById('report-extra').value = extra.text || '';
    // 锁定日期的日报字段只读（前一天在次日 12:00 后锁定）
    const ro = isDateLocked(date);
    ['report-path-checked', 'report-video-updated', 'report-extra'].forEach(id => {
      document.getElementById(id).disabled = ro;
    });
  }
  function renderHistory() {
    const reportEntries = reportDates();
    const entries = reportEntries.filter(dateHasContent);

    renderReport(reportEntries);

    const list = document.getElementById('history-list');
    if (!entries.length) {
      list.innerHTML = '<div class="history-empty">还没有投放记录，去 campaign搭建 生成第一份清单吧</div>';
      return;
    }
    list.innerHTML = entries.map(d => {
      const tasks = activeTasks(d);
      const done = tasks.filter(t => t.done).length;
      const pct = tasks.length ? Math.round(done / tasks.length * 100) : 0;
      const uac = tasks.filter(t => t.event === 'UAC2.5');
      const roas = tasks.filter(t => t.event === 'ROAS3.0');
      const isPast = isDateLocked(d);
      return `<div class="history-item" data-date="${esc(d)}">
        <div class="hi-date">${esc(d)} <span class="hi-week">${weekdayOf(d)}</span>${isPast ? '<span class="hi-readonly">已归档</span>' : ''}</div>
        <div class="hi-bar">
          <div class="hi-bar-top"><span>已完成 ${done} / ${tasks.length}</span><span>${pct}%</span></div>
          <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
        <div class="hi-detail">UAC ${uac.filter(t => t.done).length}/${uac.length} · ROAS ${roas.filter(t => t.done).length}/${roas.length}</div>
        <div class="hi-actions">
          <button type="button" class="btn btn-ghost btn-sm hi-copy" data-copy="${esc(d)}">复制日报</button>
          <button type="button" class="btn btn-ghost btn-sm hi-view" data-view="${esc(d)}">查看清单</button>
        </div>
      </div>`;
    }).join('');
  }

  /* ---------------- 设置 ---------------- */
  function renderManager(id, key) {
    const el = document.getElementById(id);
    const items = store.settings[key];
    el.innerHTML = `
      <div class="manager-list">${items.length
        ? items.map(it => {
            const label = key === 'goals' ? displayGoal(it) : it;
            return `<span class="manage-tag${key === 'goals' ? goalClass(it) : ''}">${esc(label)}<button type="button" data-item="${esc(it)}" data-key="${key}" title="删除">×</button></span>`;
          }).join('')
        : '<span class="hint">暂无，可在下方添加</span>'}</div>
      <div class="manage-add">
        <input type="text" placeholder="输入后回车添加" data-key="${key}" />
        <button type="button" class="btn btn-primary btn-sm" data-add="${key}">添加</button>
      </div>`;
  }
  function renderAccountManager() {
    const el = document.getElementById('account-manager');
    if (!el) return;
    let html = '';
    store.settings.products.forEach(p => {
      const accs = store.settings.accounts[p] || [];
      html += `<div class="account-group" data-product="${esc(p)}">
        <div class="account-group-head">
          <strong>${esc(p)}</strong><span>${accs.length} 个账户</span>
          <button type="button" class="acc-toggle" data-product="${esc(p)}" title="添加账户">+ 添加账户</button>
        </div>
        <div class="account-rows">`;
      accs.forEach(a => {
        html += `<div class="account-row">
          <span class="acc-name" title="${esc(a.name)}">${esc(a.name)}</span>
          <span class="acc-id">${esc(a.id)}</span>
          <span class="acc-type ${a.type === 'new' ? 'acc-new' : 'acc-old'}">${a.type === 'new' ? '新' : '旧'}</span>
          <button type="button" class="acc-del" data-product="${esc(p)}" data-name="${esc(a.name)}" title="删除账户">×</button>
        </div>`;
      });
      if (!accs.length) html += '<div class="account-empty">暂无账户，点右上角「添加账户」</div>';
      html += `</div>
        <div class="account-add" hidden>
          <input class="acc-name-in" placeholder="账户名称" />
          <input class="acc-id-in" placeholder="账户 ID" />
          <select class="acc-type-in"><option value="new">新 (ALL)</option><option value="old">旧 (PT)</option></select>
          <button type="button" class="btn btn-primary btn-sm acc-add-btn" data-product="${esc(p)}">添加</button>
        </div>
      </div>`;
    });
    el.innerHTML = html;
  }
  function addAccount(product, group) {
    const name = group.querySelector('.acc-name-in').value.trim();
    const id = group.querySelector('.acc-id-in').value.trim();
    const type = group.querySelector('.acc-type-in').value;
    if (!name) { toast('请输入账户名称'); return; }
    const accs = store.settings.accounts[product] || (store.settings.accounts[product] = []);
    if (accs.some(a => a.name === name)) { toast('该账户已存在'); return; }
    accs.push({ name, id, type });
    save();
    renderManagers(); renderConfig(); updateStorageHint();
    toast('已添加账户');
  }
  function removeAccount(product, name) {
    store.settings.accounts[product] = (store.settings.accounts[product] || []).filter(a => a.name !== name);
    save();
    renderManagers(); renderConfig(); updateStorageHint();
    toast('已删除账户');
  }
  /* ---------------- 广告账户批量粘贴识别 ---------------- */
  // 支持 Excel / 在线表格复制（Tab 分隔）、CSV / 空格分隔；只取 产品简称、广告账户名称、广告账户ID、新旧 四列
  function splitPasteLine(line) {
    const s = String(line || '').trim();
    if (!s) return [];
    if (s.indexOf('\t') >= 0) return s.split('\t').map(x => x.trim());
    if (s.indexOf('|') >= 0) return s.split('|').map(x => x.trim());
    return s.split(/[,，]|\s+/).filter(Boolean);
  }
  function detectAccountHeader(cells) {
    const idx = { product: -1, name: -1, id: -1, type: -1 };
    cells.forEach((c, i) => {
      const s = String(c || '').trim();
      if (/账户\s*id|account\s*id|^id$/i.test(s)) idx.id = i;
      else if (/广告账户名称|账户名称|账户名|account\s*name/i.test(s)) idx.name = i;
      else if (/产品|product/i.test(s)) idx.product = i;
      else if (/新旧|类型|type/i.test(s)) idx.type = i;
    });
    const hits = ['product', 'name', 'id', 'type'].filter(k => idx[k] >= 0).length;
    return hits >= 2 ? idx : null;
  }
  function inferAccountColumns(rows) {
    if (!rows.length) return { id: -1, type: -1, product: -1, name: -1 };
    const n = Math.max(...rows.map(r => r.length));
    const score = Array.from({ length: n }, () => ({ digit: 0, type: 0, code: 0, name: 0 }));
    rows.forEach(r => {
      r.forEach((cell, i) => {
        const s = String(cell || '').trim();
        if (!s) return;
        if (/^\d{5,15}$/.test(s)) score[i].digit++;
        if (/^(?:PT|ALL|新|旧)/i.test(s) || /[（(](?:新|旧)[）)]/.test(s)) score[i].type++;
        if (/^[A-Z]{2,6}$/.test(s)) score[i].code++;
        if (s.includes('_') || s.length >= 12) score[i].name++;
      });
    });
    const best = (field) => {
      let bi = -1, bv = 0;
      score.forEach((sc, i) => { if (sc[field] > bv) { bv = sc[field]; bi = i; } });
      return bv > 0 ? bi : -1;
    };
    return { id: best('digit'), type: best('type'), product: best('code'), name: best('name') };
  }
  function normPasteType(v) {
    const s = String(v || '').trim().toUpperCase();
    if (/旧|OLD|PT/.test(s)) return 'old';
    return 'new'; // 新 / ALL，或未注明时与手填表单一致默认新账号
  }
  function parseAccountPaste(text) {
    const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length) return { rows: [], invalid: 0 };
    const cells = lines.map(splitPasteLine).filter(r => r.length >= 2);
    if (!cells.length) return { rows: [], invalid: lines.length };
    let header = null, start = 0;
    for (let i = 0; i < Math.min(cells.length, 3); i++) {
      const h = detectAccountHeader(cells[i]);
      if (h) { header = h; start = i + 1; break; }
    }
    const cols = header || inferAccountColumns(cells.slice(start, start + 10));
    const sampleLen = cells[start] ? cells[start].length : 0;
    if (!header && cols.name < 0 && cols.id < 0) {
      // 兜底列序：5 列 = 产品|代理商|名称|ID|新旧，4 列 = 产品|名称|ID|新旧
      if (sampleLen >= 5) Object.assign(cols, { product: 0, name: 2, id: 3, type: 4 });
      else if (sampleLen === 4) Object.assign(cols, { product: 0, name: 1, id: 2, type: 3 });
    }
    const knownProducts = store.settings.products || [];
    const rows = [];
    let invalid = 0;
    cells.slice(start).forEach(raw => {
      if (rows.length >= 2000) return;
      const at = (i) => (i >= 0 && i < raw.length ? raw[i].trim() : '');
      let product = at(cols.product).toUpperCase();
      const name = at(cols.name);
      const id = at(cols.id);
      const type = normPasteType(at(cols.type));
      if (!product && name) {
        const hit = knownProducts.find(p => name.toUpperCase().split(/[^A-Z0-9]+/).includes(p.toUpperCase()));
        if (hit) product = hit.toUpperCase();
      }
      if (!/^[A-Z0-9]{2,8}$/.test(product) || !name) { invalid++; return; }
      rows.push({ product, name, id, type });
    });
    return { rows, invalid };
  }
  function bulkPasteState() {
    const parsed = parseAccountPaste(document.getElementById('bulk-paste-text').value);
    const existingProducts = store.settings.products || [];
    const newProducts = [];
    const seen = new Set();
    let add = 0, dup = 0;
    parsed.rows.forEach(r => {
      if (!existingProducts.includes(r.product) && !newProducts.includes(r.product)) newProducts.push(r.product);
      const key = accountKey(r.product, r.name);
      const exists = (store.settings.accounts[r.product] || []).some(a => a.name === r.name) || seen.has(key);
      if (exists) dup++; else { add++; seen.add(key); }
    });
    return { parsed, newProducts, add, dup };
  }
  function renderBulkPastePreview() {
    const statusEl = document.getElementById('bulk-paste-status');
    const prevEl = document.getElementById('bulk-paste-preview');
    const confirmBtn = document.getElementById('bulk-paste-confirm');
    const st = bulkPasteState();
    const { rows, invalid } = st.parsed;
    if (!rows.length) {
      statusEl.textContent = '未识别到有效账户' + (invalid ? `（跳过 ${invalid} 行）` : '');
      prevEl.innerHTML = '';
      confirmBtn.disabled = true;
      return;
    }
    statusEl.textContent = `识别 ${rows.length} 行 · 新增 ${st.add} · 重复跳过 ${st.dup} · 无效 ${invalid}` +
      (st.newProducts.length ? ` · 自动补产品：${st.newProducts.join('、')}` : '');
    const seen = new Set();
    const shown = rows.slice(0, 100);
    prevEl.innerHTML = '<table class="bulk-preview-table"><thead><tr><th>产品</th><th>账户名称</th><th>账户ID</th><th>新旧</th><th>状态</th></tr></thead><tbody>' +
      shown.map(r => {
        const key = accountKey(r.product, r.name);
        const exists = (store.settings.accounts[r.product] || []).some(a => a.name === r.name) || seen.has(key);
        seen.add(key);
        return `<tr><td>${esc(r.product)}</td><td title="${esc(r.name)}">${esc(r.name)}</td><td>${esc(r.id)}</td><td>${r.type === 'new' ? '新' : '旧'}</td><td class="${exists ? 'bulk-dup' : 'bulk-new'}">${exists ? '重复跳过' : '待新增'}</td></tr>`;
      }).join('') +
      '</tbody></table>' + (rows.length > shown.length ? `<div class="hint">仅预览前 100 行，共 ${rows.length} 行</div>` : '');
    confirmBtn.disabled = st.add === 0;
  }
  function openBulkPaste() {
    const modal = document.getElementById('bulk-paste-modal');
    if (!modal) return;
    const ta = document.getElementById('bulk-paste-text');
    ta.value = '';
    renderBulkPastePreview();
    modal.hidden = false;
    ta.focus();
  }
  function closeBulkPaste() {
    const modal = document.getElementById('bulk-paste-modal');
    if (modal) modal.hidden = true;
  }
  function confirmBulkPaste() {
    const st = bulkPasteState();
    if (!st.add) { toast('没有可新增的账户'); return; }
    st.newProducts.forEach(p => {
      if (!store.settings.products.includes(p)) store.settings.products.push(p);
      if (!Array.isArray(store.settings.accounts[p])) store.settings.accounts[p] = [];
    });
    let added = 0;
    st.parsed.rows.forEach(r => {
      const accs = store.settings.accounts[r.product] || (store.settings.accounts[r.product] = []);
      if (accs.some(a => a.name === r.name)) return;
      accs.push({ name: r.name, id: r.id, type: r.type });
      added++;
    });
    save();
    draft = normalizeDraft(draft);
    closeBulkPaste();
    renderConfig(); populateFilters(); renderManagers(); renderHistory(); updateStorageHint();
    toast(`已导入 ${added} 个账户` + (st.dup ? `，跳过重复 ${st.dup} 个` : '') +
      (st.parsed.invalid ? `，无效 ${st.parsed.invalid} 行` : '') +
      (st.newProducts.length ? `，新增产品 ${st.newProducts.join('、')}` : ''));
  }
  function renderManagers() {
    renderManager('manager-products', 'products');
    renderManager('manager-countries', 'countries');
    renderManager('manager-goals', 'goals');
    renderAccountManager();
    renderMonitorChips();
    renderDailyBuild();
  }
  // 设置页：只列出已配置的每日补建规则（产品|国家→条数），可改条数/删除，并可添加新规则
  function renderDailyBuild() {
    const box = document.getElementById('daily-build-list');
    if (!box) return;
    const rules = dailyBuildRules();
    const products = store.settings.products || [];
    const countries = store.settings.countries || [];
    const rows = rules.length ? rules.map(r => `<div class="daily-build-row">
        <span class="daily-build-name">${esc(r.product)}</span>
        <span class="daily-build-country">${esc(r.country)}</span>
        <span class="daily-build-label">每账户每天</span>
        <input type="number" class="daily-build-count" data-key="${esc(r.key)}" min="1" max="20" value="${r.per}" />
        <span class="daily-build-label">条 UAC2.5</span>
        <button type="button" class="daily-build-del" data-key="${esc(r.key)}" title="删除这条规则">×</button>
      </div>`).join('') : '<div class="monitor-hint">还没有补建规则，点下方「+ 添加规则」新增</div>';
    const form = dailyAddOpen ? `<div class="daily-build-form">
        <select id="daily-build-product" class="daily-build-select" title="产品">
          ${products.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}
        </select>
        <select id="daily-build-country" class="daily-build-select" title="国家">
          ${countries.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
        </select>
        <span class="daily-build-label">每账户每天</span>
        <input type="number" id="daily-build-new-count" class="daily-build-count" min="1" max="20" value="2" />
        <span class="daily-build-label">条</span>
        <button type="button" class="btn btn-primary btn-sm" id="daily-build-confirm">添加</button>
        <button type="button" class="btn btn-ghost btn-sm" id="daily-build-cancel">取消</button>
      </div>` : `<button type="button" class="btn btn-ghost btn-sm daily-build-add-toggle" id="daily-build-add-toggle">+ 添加规则</button>`;
    box.innerHTML = rows + form;
  }
  function renderMonitorChips() {
    const products = store.settings.products || [];
    const selected = store.settings.monitorProducts || [];
    renderChips('monitor-product-chips', products, selected);
    const countries = store.settings.countries || [];
    renderChips('monitor-country-chips', countries, watchCountries());
  }
  // 某天某产品某事件的各国条数与目标（用于 7 天建记录格子与明细）
  function eventCountryDetail(date, product, event, watch) {
    const rec = store.dates[date];
    const tasks = (rec && Array.isArray(rec.tasks)) ? rec.tasks : [];
    return watch.map(c => {
      const list = tasks.filter(t => t.product === product && t.event === event && t.country === c);
      const goals = [...new Set(list.map(t => t.goal).filter(Boolean))];
      return { c, n: list.length, goals };
    });
  }
  // 今天列「需要补什么」文案：不列已建国家，只写不用补 / 需补方向条数
  function todayNeedText(date, product, event) {
    if (event === 'UAC2.5') {
      const dailyOff = dailySkipped(date, product);
      const gapOff = gapSkipped(date, product);
      const parts = [];
      const g = uacGapRules(date).find(x => x.product === product);
      if (g) {
        const missing = g.countries.filter(c => !hasUacTask(date, product, c));
        if (missing.length) parts.push(missing.length === 1 ? `${missing[0]} 1条` : `${missing.join('/')} 各1条`);
      }
      const d = dailyOff ? null : dailyMissing(date).find(x => x.product === product);
      if (d) d.rules.forEach(r => parts.push(`${r.country} ${r.per}条`));
      if (parts.length) return '补 ' + parts.join('、');
      if (dailyOff || gapOff) return '已顺延';
      return addedUacToday(date, product) ? '已添加' : '不用补';
    }
    if (coverAddedToday(date, product)) return '已添加';
    if (coverSkipped(date, product)) return '已顺延';
    const c = roasCoverRules(date).find(x => x.product === product);
    if (!c) return '不用补';
    return c.missing.length === 1
      ? `补 ${c.missing[0]} ${c.per}条`
      : `补 ${c.missing.join('/')} 各${c.per}条`;
  }
  function addedBriefText(date, product, event) {
    const rec = store.dates[date];
    return (rec && isPlainObject(rec.addedBrief) && rec.addedBrief[`${product}|${event}`]) || '';
  }
  // 今天列点格子后的原因说明：写清楚为什么不用补 / 为什么要补 / 补了什么
  function todayNeedReason(date, product, event) {
    const cfg = ruleCfg();
    if (event === 'UAC2.5') {
      const dailyOff = dailySkipped(date, product);
      const gapOff = gapSkipped(date, product);
      const reasons = [];
      const g = uacGapRules(date).find(x => x.product === product);
      if (g) {
        const missing = g.countries.filter(c => !hasUacTask(date, product, c));
        if (missing.length) reasons.push(`${missing.join('/')} 近 4 天无 UAC2.5，每方向补 1 条`);
      }
      const d = dailyOff ? null : dailyMissing(date).find(x => x.product === product);
      if (d) d.rules.forEach(r => {
        const have = Math.min(...r.accounts.map(a => a.have));
        reasons.push(`每日补建 ${r.country} 每账户 ${r.per} 条，现有 ${have} 条`);
      });
      if (reasons.length) return `${date} · ${product} · UAC：${reasons.join('；')}（优先新账号）`;
      if (dailyOff || gapOff) return `${date} · ${product} · UAC：今日提醒已顺延一天，所以不用补`;
      const brief = addedBriefText(date, product, 'UAC2.5');
      if (brief) return `${date} · ${product} · UAC：已添加 ${brief}`;
      if (addedUacToday(date, product)) return `${date} · ${product} · UAC：已一键添加补齐，今天不用再补`;
      return `${date} · ${product} · UAC：无断更方向、无每日补建缺口，所以不用补`;
    }
    const days = cfg.coverDays || 7;
    const per = cfg.coverCount || 2;
    const briefRoas = addedBriefText(date, product, 'ROAS3.0');
    if (briefRoas) return `${date} · ${product} · 3.0：已添加 ${briefRoas}`;
    if (coverAddedToday(date, product)) return `${date} · ${product} · 3.0：已按「连续 ${days} 天未添加」一键添加过，今天不用再补`;
    if (coverSkipped(date, product)) return `${date} · ${product} · 3.0：今日提醒已顺延一天，所以不用补`;
    const c = roasCoverRules(date).find(x => x.product === product);
    if (c) return `${date} · ${product} · 3.0：${c.missing.join('/')} 方向连续 ${days} 天未添加 ROAS3.0，按规则各补 ${per} 条（优先新账号）`;
    return `${date} · ${product} · 3.0：近 ${days} 天每个方向都至少添加过 1 次 ROAS3.0，所以不用补`;
  }
  // 近 7 天建记录网格：历史列列已建国家，今天列显示「不用补 / 需补什么」；点今天格看原因，点历史格看明细
  function renderUacGrid(date) {
    const days = [6, 5, 4, 3, 2, 1, 0].map(i => shiftDate(date, -i));
    const rules = dailyBuildRules();
    const products = [];
    (store.settings.monitorProducts || []).forEach(p => { if (!products.includes(p)) products.push(p); });
    rules.forEach(r => { if (!products.includes(r.product)) products.push(r.product); });
    if (!products.length) return '';
    const watch = watchCountries();
    const headCells = days.map((d, i) =>
      `<th class="${i === 6 ? 'is-today' : ''}">${i === 6 ? '今天<br>' : ''}${esc(d.slice(5).replace('-', '/'))}</th>`).join('');
    const evs = [{ key: 'UAC2.5', label: 'UAC' }, { key: 'ROAS3.0', label: '3.0' }];
    const fmtDetail = (ev, x) => `${x.c} ${x.n}条${ev.key === 'ROAS3.0' && x.goals.length ? '(' + x.goals.join('/') + ')' : ''}`;
    const rows = products.map(p => evs.map((ev, ei) => {
      const cells = days.map((d, i) => {
        const detail = eventCountryDetail(d, p, ev.key, watch);
        const built = detail.filter(x => x.n > 0);
        const isToday = i === 6;
        const active = !!(gridDetail && gridDetail.date === d && gridDetail.product === p && gridDetail.event === ev.key);
        let cls = built.length ? 'done' : 'empty';
        let label = built.length === watch.length ? `全${watch.length}国`
          : built.length ? built.map(x => x.c).join(' ') : '—';
        if (isToday) {
          label = todayNeedText(date, p, ev.key);
          cls = label.startsWith('补 ') ? 'need'
            : label === '已添加' ? 'added'
            : label === '已顺延' ? 'skipped' : 'noneed';
        }
        const title = detail.map(x => fmtDetail(ev, x)).join('、');
        return `<td class="uac-cell ev-${ev.key === 'UAC2.5' ? 'uac' : 'roas'} ${cls} ${isToday ? 'is-today' : ''} ${active ? 'is-active' : ''}"
          data-date="${d}" data-product="${esc(p)}" data-event="${ev.key}"
          title="${esc(d)} ${esc(p)} ${ev.label}：${esc(title)}（监控国家 ${built.length}/${watch.length}）">${esc(label)}</td>`;
      }).join('');
      return `<tr>${ei === 0 ? `<th rowspan="2">${esc(p)}</th>` : ''}<th class="uac-ev-label ${ev.key === 'UAC2.5' ? 'ev-uac' : 'ev-roas'}">${ev.label}</th>${cells}</tr>`;
    }).join('')).join('');
    let detailHtml = '';
    if (gridDetail) {
      const ev = evs.find(x => x.key === gridDetail.event) || evs[0];
      const text = gridDetail.date === date
        ? todayNeedReason(date, gridDetail.product, ev.key)
        : (() => {
            const detail = eventCountryDetail(gridDetail.date, gridDetail.product, ev.key, watch);
            const x = detail.map(d => fmtDetail(ev, d)).join('、');
            const built = detail.filter(d => d.n > 0).length;
            return `${gridDetail.date} · ${gridDetail.product} · ${ev.label}：${x}（监控国家 ${built}/${watch.length}）`;
          })();
      detailHtml = `<div class="uac-grid-detail">${esc(text)}</div>`;
    }
    return `<div class="uac-grid-wrap">
        <div class="uac-grid-title">近 7 天建记录 <span>历史为已建国家 · 今天列显示需补什么 · 点今天格看原因，点历史格看明细</span></div>
        <table class="uac-grid"><thead><tr><th>产品</th><th>事件</th>${headCells}</tr></thead><tbody>${rows}</tbody></table>
        ${detailHtml}
      </div>`;
  }
  // 待补提醒：规则加量页头部徽标 + 独立面板（断更排查 / 每日补建，按以前的模式一键添加或顺延）
  function renderUacGapAlert() {
    const gaps = uacGapRules(currentDate);
    const daily = dailyMissing(currentDate);
    const covers = roasCoverRules(currentDate);
    const n = gaps.length + daily.length + covers.length;
    [['rules-gap-toggle', 'rules-gap-badge']].forEach(([tid, bid]) => {
      const toggle = document.getElementById(tid);
      const badge = document.getElementById(bid);
      if (badge) {
        badge.textContent = n || '✓';
        badge.classList.toggle('ok', n === 0);
        badge.hidden = false;
      }
      if (toggle) {
        toggle.classList.toggle('has-gap', n > 0);
        toggle.setAttribute('aria-expanded', gapExpanded ? 'true' : 'false');
        toggle.title = n ? `${n} 项今日待补（3.0 未添加 / UAC 断更 / 每日补建），点此${gapExpanded ? '收起' : '展开'}提醒面板` : '今日无待补项';
      }
    });
    const el = document.getElementById('uac-gap-alert');
    if (!el) return;
    el.hidden = !gapExpanded;
    if (!gapExpanded) return;

    const rows = [];
    covers.forEach(c => {
      const planText = c.missing.length === 1
        ? `${c.missing[0]} 补 ${c.per} 条`
        : `${c.missing.join('/')} 各补 ${c.per} 条`;
      rows.push(`<div class="uac-gap-row roas-cover-row">
        <div class="uac-gap-name">${esc(c.product)} 3.0 未添加</div>
        <div class="uac-gap-desc">连续 ${c.days} 天未添加 ROAS3.0 · ${esc(planText)}（优先新账号）</div>
        <button type="button" class="btn btn-ghost btn-sm cover-skip" data-product="${esc(c.product)}" ${readOnly ? 'disabled' : ''}>顺延一天</button>
        <button type="button" class="btn btn-primary btn-sm cover-add" data-product="${esc(c.product)}" ${readOnly ? 'disabled' : ''}>一键添加</button>
      </div>`);
    });
    gaps.forEach(g => {
      const missing = g.countries.filter(c => !hasUacTask(currentDate, g.product, c));
      if (!missing.length) return;
      rows.push(`<div class="uac-gap-row">
        <div class="uac-gap-name">${esc(g.product)} 断更</div>
        <div class="uac-gap-desc">断更国家 · ${esc(missing.join('/'))} · 每国 1 条（优先新账号）</div>
        <button type="button" class="btn btn-ghost btn-sm gap-skip" data-product="${esc(g.product)}" ${readOnly ? 'disabled' : ''}>顺延一天</button>
        <button type="button" class="btn btn-primary btn-sm uac-gap-add" data-product="${esc(g.product)}" ${readOnly ? 'disabled' : ''}>一键添加</button>
      </div>`);
    });
    daily.forEach(d => {
      const detail = d.rules.map(r => `${r.country} ${r.per}条`).join('、');
      rows.push(`<div class="uac-gap-row">
        <div class="uac-gap-name">${esc(d.product)} 每日补建</div>
        <div class="uac-gap-desc">${esc(detail)} · 每账户补齐</div>
        <button type="button" class="btn btn-ghost btn-sm daily-skip" data-product="${esc(d.product)}" ${readOnly ? 'disabled' : ''}>顺延一天</button>
        <button type="button" class="btn btn-primary btn-sm daily-add" data-product="${esc(d.product)}" ${readOnly ? 'disabled' : ''}>一键添加</button>
      </div>`);
    });
    const skippedGap = (store.settings.monitorProducts || []).filter(p => gapSkipped(currentDate, p));
    const skippedDaily = [];
    dailyBuildRules().forEach(r => { if (!skippedDaily.includes(r.product) && dailySkipped(currentDate, r.product)) skippedDaily.push(r.product); });
    const skippedCover = coverSkippedProducts(currentDate);
    const restore = []
      .concat(skippedCover.map(p => `<span class="uac-gap-foot-hint">${esc(p)} 3.0 未添加提醒已顺延一天</span><button type="button" class="btn btn-ghost btn-sm cover-restore" data-product="${esc(p)}" ${readOnly ? 'disabled' : ''}>恢复</button>`))
      .concat(skippedDaily.map(p => `<span class="uac-gap-foot-hint">${esc(p)} 每日补建已顺延一天</span><button type="button" class="btn btn-ghost btn-sm daily-restore" data-product="${esc(p)}" ${readOnly ? 'disabled' : ''}>恢复</button>`))
      .concat(skippedGap.map(p => `<span class="uac-gap-foot-hint">${esc(p)} 断更提醒已顺延一天</span><button type="button" class="btn btn-ghost btn-sm gap-restore" data-product="${esc(p)}" ${readOnly ? 'disabled' : ''}>恢复</button>`))
      .join('');
    el.innerHTML = `<div class="uac-alert-head">
        <div class="uac-alert-title">待补提醒${n ? ` · ${n} 项` : ''}</div>
        <div class="uac-alert-head-actions">
          <button type="button" class="btn btn-ghost btn-sm gap-undo" id="gap-undo" title="撤回最近一次添加" ${readOnly || !undoStack.length ? 'disabled' : ''}>↩ 撤回添加</button>
          <button type="button" class="uac-alert-close" id="uac-alert-close" title="收起">×</button>
        </div>
      </div>
      ${renderUacGrid(currentDate)}
      ${n ? '' : '<div class="uac-alert-sub uac-gap-ok">今日无待补项</div>'}
      ${rows.length ? `<div class="uac-gap-list">${rows.join('')}</div>` : ''}
      ${restore ? `<div class="uac-gap-foot">${restore}</div>` : ''}`;
  }
  // 3.0 连续未添加一键补建：每个命中方向各补 2 条 ROAS3.0（优先新账号，ID=90 / 其余 70/80），可撤回
  function addRoasCover(product) {
    if (readOnly) { toast('历史日期只读，请切回今天再补建'); return; }
    const target = roasCoverRules(currentDate).find(x => x.product === product);
    if (!target) { toast('该产品暂无 3.0 未添加提醒，或今日已添加'); return; }
    const pool = newFirstAccountPool(store.settings.accounts[product] || []);
    if (!pool.length) { toast(`${product} 未配置账户，请到设置页添加`); return; }
    const beforeSnapshot = snapshotDate(currentDate);
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    const tasks = Array.isArray(rec.tasks) ? rec.tasks : (rec.tasks = []);
    const known = new Set(tasks.map(t => t.id));
    const used = {};
    tasks.forEach(t => {
      const key = [t.product, t.country, t.event, t.goal, t.account].join('|');
      used[key] = Math.max(used[key] || 0, Number(t.seq) || 0);
    });
    let added = 0;
    const addedTasks = [];
    const cfg = ruleCfg();
    const pos = {};
    target.plan.forEach((c) => {
      const idx = pos[c] || 0;
      pos[c] = idx + 1;
      const acc = pool[idx % pool.length];
      const goals = c === 'ID' ? [cfg.goalID] : [cfg.goalA, cfg.goalB];
      const g = goals[idx % goals.length];
      const key = [product, c, 'ROAS3.0', g, acc.name].join('|');
      used[key] = (used[key] || 0) + 1;
      const seq = used[key];
      const id = `${product}|${c}|ROAS3.0|${g}|${acc.name}|${seq}`;
      const task = {
        id, product, country: c, event: 'ROAS3.0', goal: g,
        account: acc.name, accountId: acc.id, accountType: acc.type, seq,
        done: false, doneAt: null
      };
      if (pushTask(tasks, known, task)) { added++; addedTasks.push(task); }
    });
    if (added > 0) {
      pushUndo(beforeSnapshot);
      rec.coverAdded = Object.assign({}, rec.coverAdded, { [product]: true });
      recordAddedBrief(rec, product, 'ROAS3.0', addedTasks);
      pushSummaryLog(currentDate, `${product} - 3.0连续${target.days}天未添加 - ${target.missing.map(c => c + '方向' + target.per + '条').join('/')} 补${added}条(优先新账号)`, added);
    }
    save();
    renderConfigSummary();
    renderOverview(); renderList(); renderHistory(); renderUacGapAlert(); updateStorageHint();
    syncUndoButtons();
    toast(added ? `已添加 ${added} 条 ${product} ROAS3.0 任务` : '这些任务已存在，无需重复添加');
  }
  // 3.0 未集齐顺延：按产品+日期独立保存，与 UAC 断更 / 每日补建顺延互不影响
  function skipCoverToday(product, skip) {
    if (readOnly) { toast('历史日期只读，不能修改提醒'); return; }
    if (!ruleProducts().includes(product)) return;
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    rec.coverSkip = Object.assign({}, rec.coverSkip);
    if (skip) rec.coverSkip[product] = true;
    else delete rec.coverSkip[product];
    save();
    renderUacGapAlert(); updateStorageHint();
    toast(skip ? `已将 ${product} 3.0 未添加提醒顺延一天，明天自动恢复` : `已恢复 ${product} 3.0 未添加提醒`);
  }
  // 断更一键补建：只补该产品断更的国家，每国 1 条，账号优先「新」(无新账号才用旧账号)
  function addMissedUac(products) {
    if (readOnly) { toast('历史日期只读，请切回今天再补建'); return; }
    const rules = uacGapRules(currentDate).filter(g => products.includes(g.product));
    const targets = rules.filter(g => (store.settings.accounts[g.product] || []).length &&
      g.countries.some(c => !hasUacTask(currentDate, g.product, c)));
    if (!targets.length) { toast('这些产品暂无断更国家，或还没配置账户'); return; }
    // 追加前快照，纳入撤回栈：一键补建也可逐步回退
    const beforeSnapshot = snapshotDate(currentDate);
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    const tasks = Array.isArray(rec.tasks) ? rec.tasks : (rec.tasks = []);
    const known = new Set(tasks.map(t => t.id));
    let added = 0;
    const addedByProduct = {};
    targets.forEach(g => {
      const accs = store.settings.accounts[g.product] || [];
      const acc = accs.find(a => a.type === 'new') || accs[0];
      g.countries.forEach(c => {
        if (hasUacTask(currentDate, g.product, c)) return; // 只补断更（今天还没建）的国家
        const id = `${g.product}|${c}|UAC2.5||${acc.name}|1`;
        if (known.has(id)) return;
        known.add(id);
        const task = {
          id, product: g.product, country: c, event: 'UAC2.5', goal: '',
          account: acc.name, accountId: acc.id, accountType: acc.type, seq: 1,
          done: false, doneAt: null
        };
        tasks.push(task);
        (addedByProduct[g.product] = addedByProduct[g.product] || []).push(task);
        added++;
      });
    });
    if (added > 0) {
      pushUndo(beforeSnapshot);
      rec.gapAdded = Object.assign({}, rec.gapAdded);
      targets.forEach(g => { rec.gapAdded[g.product] = true; });
      Object.keys(addedByProduct).forEach(p => recordAddedBrief(rec, p, 'UAC2.5', addedByProduct[p]));
      const countryText = targets.map(g => `${g.product}:${g.countries.join('/')}`).join(' ');
      pushSummaryLog(currentDate, `${countryText} - UAC2.5 - 每国1条(优先新账号)`, added);
    }
    save();
    renderConfigSummary();
    renderOverview(); renderList(); renderHistory(); renderUacGapAlert(); updateStorageHint();
    syncUndoButtons();
    toast(added ? `已添加 ${added} 条 UAC 任务` : '这些任务已存在，无需重复添加');
  }
  // 每日补建：按该产品各「国家规则」补齐每账户 N 条，可撤回；顺延一天按产品+日期保存
  function addDailyBuild(product) {
    const target = dailyMissing(currentDate).find(d => d.product === product);
    if (!target) { toast('该产品的每日补建已建够或今日已顺延'); return; }
    if (readOnly) { toast('历史日期只读，请切回今天再补建'); return; }
    const beforeSnapshot = snapshotDate(currentDate);
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    const tasks = Array.isArray(rec.tasks) ? rec.tasks : (rec.tasks = []);
    const known = new Set(tasks.map(t => t.id));
    let added = 0;
    const addedTasks = [];
    target.rules.forEach(rule => {
      rule.accounts.forEach(m => {
        let need = m.need - m.have;
        for (let seq = 1; seq <= rule.per && need > 0; seq++) {
          const id = `${product}|${rule.country}|UAC2.5||${m.name}|${seq}`;
          if (known.has(id)) continue;
          known.add(id);
          const task = {
            id, product, country: rule.country, event: 'UAC2.5', goal: '',
            account: m.name, accountId: m.id, accountType: m.type, seq,
            done: false, doneAt: null
          };
          tasks.push(task);
          addedTasks.push(task);
          added++; need--;
        }
      });
    });
    if (added > 0) {
      pushUndo(beforeSnapshot);
      rec.dailyAdded = Object.assign({}, rec.dailyAdded, { [product]: true });
      recordAddedBrief(rec, product, 'UAC2.5', addedTasks);
      const ruleText = target.rules.map(r => `${r.country}${r.per}条`).join('、');
      pushSummaryLog(currentDate, `${product} - 每日${ruleText} - UAC2.5`, added);
    }
    save();
    renderConfigSummary();
    renderOverview(); renderList(); renderHistory(); renderUacGapAlert(); updateStorageHint();
    syncUndoButtons();
    toast(added ? `已添加 ${added} 条 ${product} 每日任务` : '这些任务已存在，无需重复添加');
  }
  function skipDailyToday(product, skip) {
    if (readOnly) { toast('历史日期只读，不能修改提醒'); return; }
    if (!dailyBuildRules().some(r => r.product === product)) return;
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    rec.dailySkip = Object.assign({}, rec.dailySkip);
    if (skip) rec.dailySkip[product] = true;
    else delete rec.dailySkip[product];
    save();
    renderUacGapAlert(); updateStorageHint();
    toast(skip ? `已将 ${product} 每日补建顺延一天，明天自动恢复` : `已恢复 ${product} 每日补建提醒`);
  }
  // 断更顺延：与每日补建各自独立，按产品+日期保存
  function skipGapToday(product, skip) {
    if (readOnly) { toast('历史日期只读，不能修改提醒'); return; }
    if (!(store.settings.monitorProducts || []).includes(product)) return;
    const rec = store.dates[currentDate] || (store.dates[currentDate] = {});
    rec.gapSkip = Object.assign({}, rec.gapSkip);
    if (skip) rec.gapSkip[product] = true;
    else delete rec.gapSkip[product];
    save();
    renderUacGapAlert(); updateStorageHint();
    toast(skip ? `已将 ${product} 断更提醒顺延一天，明天自动恢复` : `已恢复 ${product} 断更提醒`);
  }
  function renderProcessBase() {
    const b = store.settings.processBase;
    document.getElementById('process-base-date').value = b.date;
    document.getElementById('process-base-number').value = b.number;
    document.getElementById('process-base-preview').textContent =
      `例：${b.date} → _处理${b.number}`;
  }
  function renderWorkdayBase() {
    const b = store.settings.workdayBase;
    document.getElementById('workday-base-date').value = b.date;
    document.getElementById('workday-base-number').value = b.number;
    document.getElementById('workday-base-preview').textContent =
      `例：${b.date} → 当月第${b.number}个工作日`;
  }
  function addSetting(key, value) {
    value = String(value || '').trim();
    if (!value) return;
    if (key === 'goals') {
      value = normGoal(value);
      if (!value) { toast('目标需为数字，如 70'); return; }
    }
    if (store.settings[key].includes(value)) { toast('已存在该项'); return; }
    store.settings[key].push(value);
    save();
    draft = normalizeDraft(draft);
    renderConfig(); populateFilters(); renderManagers(); renderHistory(); updateStorageHint();
    if (key === 'products') { renderUacGapAlert(); renderRules(); }
    toast('已添加 ' + displayGoal(value));
  }
  // 删除产品/国家时同步清理各日期录入、建议与顺延/已添加标记，避免同名重建后旧状态复活
  function purgeDateRefs(opts) {
    Object.keys(store.dates).forEach(d => {
      const rec = store.dates[d];
      if (!isPlainObject(rec)) return;
      if (opts.product) {
        ['dailySkip', 'gapSkip', 'coverSkip', 'gapAdded', 'dailyAdded', 'coverAdded'].forEach(k => {
          if (isPlainObject(rec[k])) delete rec[k][opts.product];
        });
      }
      if (isPlainObject(rec.ruleInput)) {
        const inp = rec.ruleInput;
        ['counts', 'lit'].forEach(k => {
          if (!isPlainObject(inp[k])) return;
          Object.keys(inp[k]).forEach(cellKey => {
            const parts = splitBuildKey(cellKey);
            if (!parts) return;
            if (opts.product && parts.product === opts.product) delete inp[k][cellKey];
            if (opts.country && parts.country === opts.country) delete inp[k][cellKey];
          });
        });
        if (Array.isArray(inp.suggestions)) {
          inp.suggestions = inp.suggestions.filter(s =>
            isPlainObject(s) && !(opts.product && s.product === opts.product) && !(opts.country && s.country === opts.country));
        }
      }
    });
  }
  function removeSetting(key, value) {
    store.settings[key] = store.settings[key].filter(x => x !== value);
    const db = dailyBuildMap();
    if (key === 'products') {
      delete store.settings.accounts[value];
      Object.keys(db).forEach(k => { const parts = splitBuildKey(k); if (parts && parts.product === value) delete db[k]; });
      store.settings.monitorProducts = (store.settings.monitorProducts || []).filter(p => p !== value);
      purgeDateRefs({ product: value });
    } else if (key === 'countries') {
      Object.keys(db).forEach(k => { const parts = splitBuildKey(k); if (parts && parts.country === value) delete db[k]; });
      store.settings.monitorCountries = (store.settings.monitorCountries || []).filter(c => c !== value);
      ruleCfg().countries = (ruleCfg().countries || []).filter(c => c !== value);
      purgeDateRefs({ country: value });
    }
    store.settings.dailyBuild = db;
    save();
    draft = normalizeDraft(draft);
    markDraft();
    renderConfig(); populateFilters(); renderManagers(); renderHistory(); updateStorageHint();
    if (key === 'products') { renderUacGapAlert(); renderRules(); }
    toast('已移除 ' + displayGoal(value));
  }
  function updateStorageHint() {
    const bytes = lastStoreBytes == null ? new Blob([JSON.stringify(store)]).size : lastStoreBytes;
    const hint = document.getElementById('storage-hint');
    if (hint) hint.textContent =
      `当前占用约 ${(bytes / 1024).toFixed(1)} KB · 数据仅存于本机浏览器，不会上传`;
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    function setGapExpanded(open) {
      gapExpanded = !!open;
      store.ui = store.ui || {};
      store.ui.gapExpanded = gapExpanded;
      save();
      renderUacGapAlert();
      if (gapExpanded) {
        const el = document.getElementById('uac-gap-alert');
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
    // 规则加量页「待补提醒」：展开/收起待补面板
    const rulesGapToggle = document.getElementById('rules-gap-toggle');
    if (rulesGapToggle) rulesGapToggle.addEventListener('click', () => setGapExpanded(!gapExpanded));
    // 待补面板：断更一键补建 / 顺延 / 恢复 / 近四天网格明细
    const gapAlert = document.getElementById('uac-gap-alert');
    if (gapAlert) gapAlert.addEventListener('click', e => {
      if (e.target.closest('#uac-alert-close')) { setGapExpanded(false); return; }
      if (e.target.closest('#gap-undo')) { undoLastAdd(); return; }
      const cell = e.target.closest('.uac-cell');
      if (cell) {
        const d = cell.dataset.date, p = cell.dataset.product, ev = cell.dataset.event;
        gridDetail = (gridDetail && gridDetail.date === d && gridDetail.product === p && gridDetail.event === ev)
          ? null : { date: d, product: p, event: ev };
        renderUacGapAlert();
        return;
      }
      const coverAdd = e.target.closest('.cover-add');
      if (coverAdd) { addRoasCover(coverAdd.dataset.product); return; }
      const gapAdd = e.target.closest('.uac-gap-add');
      if (gapAdd) { addMissedUac([gapAdd.dataset.product]); return; }
      const dailyAdd = e.target.closest('.daily-add');
      if (dailyAdd) { addDailyBuild(dailyAdd.dataset.product); return; }
      const coverSkipBtn = e.target.closest('.cover-skip');
      if (coverSkipBtn) { skipCoverToday(coverSkipBtn.dataset.product, true); return; }
      const gapSkipBtn = e.target.closest('.gap-skip');
      if (gapSkipBtn) { skipGapToday(gapSkipBtn.dataset.product, true); return; }
      const dailySkipBtn = e.target.closest('.daily-skip');
      if (dailySkipBtn) { skipDailyToday(dailySkipBtn.dataset.product, true); return; }
      const coverRestore = e.target.closest('.cover-restore');
      if (coverRestore) { skipCoverToday(coverRestore.dataset.product, false); return; }
      const gapRestore = e.target.closest('.gap-restore');
      if (gapRestore) { skipGapToday(gapRestore.dataset.product, false); return; }
      const dailyRestore = e.target.closest('.daily-restore');
      if (dailyRestore) { skipDailyToday(dailyRestore.dataset.product, false); return; }
    });
    document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));
    document.getElementById('btn-today').addEventListener('click', () => setDate(todayStr()));
    document.getElementById('btn-yesterday').addEventListener('click', () => setDate(shiftDate(currentDate, -1)));
    document.getElementById('date-picker').addEventListener('change', e => { if (e.target.value) setDate(e.target.value); });

    // 受限处理：与 campaign搭建 一致——前一天 / 日期选择器 / 今天，同样不进入未来
    document.getElementById('restricted-prev').addEventListener('click', () => setDate(shiftDate(currentDate, -1)));
    document.getElementById('restricted-today').addEventListener('click', () => setDate(todayStr()));
    document.getElementById('restricted-date-picker').addEventListener('change', e => {
      if (e.target.value) setDate(e.target.value);
    });
    // 规则加量：日期联动 / 解析 / 配置 / 建议清单 / 一键添加
    document.getElementById('rules-prev').addEventListener('click', () => setDate(shiftDate(currentDate, -1)));
    document.getElementById('rules-today').addEventListener('click', () => setDate(todayStr()));
    document.getElementById('rules-date-picker').addEventListener('change', e => { if (e.target.value) setDate(e.target.value); });
    const parseCountsBtn = document.getElementById('rules-parse-counts');
    if (parseCountsBtn) parseCountsBtn.addEventListener('click', () => fillRuleFromPaste());
    const pasteToggle = document.getElementById('rules-paste-toggle');
    if (pasteToggle) pasteToggle.addEventListener('click', () => {
      if (readOnly) { toast('历史日期只读，无法解析'); return; }
      const box = document.getElementById('rules-paste-box');
      if (!box) return;
      const open = box.hidden;
      box.hidden = !open;
      pasteToggle.textContent = open ? '收起粘贴' : '粘贴 3.0 数量';
      if (open) document.getElementById('rules-counts-text')?.focus();
    });
    // 点击页面空白处收起点亮弹窗
    document.addEventListener('click', e => {
      if (!e.target.closest('.lit-picker') && !e.target.closest('.lit-cell')) closeLitPicker();
    });
    document.getElementById('rules-generate').addEventListener('click', generateRuleSuggestions);
    document.getElementById('rules-add').addEventListener('click', addRuleSuggestions);
    document.getElementById('rules-undo').addEventListener('click', undoLastAdd);
    document.getElementById('rules-clear-input').addEventListener('click', clearRuleInput);
    document.getElementById('rules-check-all').addEventListener('click', () => setAllRuleSuggestions(true));
    document.getElementById('rules-uncheck-all').addEventListener('click', () => setAllRuleSuggestions(false));
    const headCheck = document.getElementById('rules-head-check');
    if (headCheck) headCheck.addEventListener('change', e => setAllRuleSuggestions(e.target.checked));
    const rulesTbody = document.getElementById('rules-tbody');
    if (rulesTbody) rulesTbody.addEventListener('change', e => {
      const box = e.target.closest('.sug-check');
      if (!box) return;
      const input = ruleInputOf();
      const s = input.suggestions[Number(box.dataset.index)];
      if (!s || s.added || s.existed) return;
      s.checked = box.checked;
      save();
      updateRulesPreview();
      if (headCheck) headCheck.checked = input.suggestions.length > 0 && input.suggestions.every(x => x.checked || x.added);
    });
    // 点亮格子、规则说明标签都是 button，点击触发 click
    document.getElementById('view-rules').addEventListener('click', e => {
      const lit = e.target.closest('.lit-cell');
      if (lit) { openLitPicker(lit.dataset.key, lit); return; }
      const infoBtn = e.target.closest('.rule-info-btn, .rule-stat-chip');
      if (infoBtn) { openRuleInfo(infoBtn.dataset.rule); return; }
    });
    // 可搜索账户下拉：聚焦/输入展开并筛选，点选项选中，点外部收起
    const accSearch = document.getElementById('account-search');
    const accPanel = document.getElementById('account-panel');
    accSearch.addEventListener('focus', () => renderAccountPanel(accSearch.value.includes(' · ') ? '' : accSearch.value));
    accSearch.addEventListener('input', () => renderAccountPanel(accSearch.value));
    accPanel.addEventListener('click', e => {
      const item = e.target.closest('.combo-item');
      if (item) selectAccount(item.dataset.name);
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#account-combo')) accPanel.hidden = true;
    });
    // 处理后缀只读：完全由基准与日期算出，不可手动覆盖（无输入监听）
    // 添加 / 删除受限记录
    document.getElementById('restricted-add').addEventListener('click', addRestriction);
    document.getElementById('restricted-groups').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); addRestriction(); }
    });
    document.getElementById('restricted-list').addEventListener('click', e => {
      const del = e.target.closest('.ri-del');
      if (del) removeRestriction(Number(del.dataset.index));
    });

    ['product-chips', 'country-chips', 'event-chips'].forEach(id => {
      document.getElementById(id).addEventListener('click', e => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const key = id === 'product-chips' ? 'products' : id === 'country-chips' ? 'countries' : 'events';
        const v = btn.dataset.value;
        if (key === 'events') {
          // 事件类型单选：点击即切换到该事件；切到 ROAS 且未设目标时预置 90
          draft.events = [v];
          if (eventConfig(v).needGoals && !draft.goals.length) draft.goals = [DEFAULT_ROAS_GOAL];
          draft.count = normalizeCount(draft.count, v);
        } else {
          const i = draft[key].indexOf(v);
          if (i >= 0) draft[key].splice(i, 1); else draft[key].push(v);
          if (key === 'products') {
            draft.selectedAccounts = draft.selectedAccounts.filter(k => {
              const p = splitAccountKey(k);
              return p && draft.products.includes(p.product);
            });
          }
        }
        markDraft();
        renderConfig();
      });
    });

    // 添加方式：按产品（产品×国家共 N 条）/ 按账户（每个账户 N 条）
    document.getElementById('add-mode-chips').addEventListener('click', e => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      draft.addMode = normalizeAddMode(btn.dataset.value);
      markDraft();
      renderConfig();
    });

    document.getElementById('account-chips').addEventListener('click', e => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const event = draft.events[0] || 'UAC2.5';
      draft.count = normalizeCount(btn.dataset.value, event);
      markDraft();
      renderConfig();
    });

    document.getElementById('build-account-chips').addEventListener('click', e => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const key = btn.dataset.value;
      const i = draft.selectedAccounts.indexOf(key);
      if (i >= 0) draft.selectedAccounts.splice(i, 1);
      else draft.selectedAccounts.push(key);
      markDraft();
      renderConfig();
    });

    document.getElementById('account-select-all').addEventListener('click', () => {
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const visible = [];
      draft.products.forEach(p => {
        (store.settings.accounts[p] || []).forEach(acc => visible.push(accountKey(p, acc.name)));
      });
      if (!visible.length) { toast('请先选择产品'); return; }
      const allSelected = visible.every(k => draft.selectedAccounts.includes(k));
      if (allSelected) {
        draft.selectedAccounts = draft.selectedAccounts.filter(k => !visible.includes(k));
      } else {
        visible.forEach(k => { if (!draft.selectedAccounts.includes(k)) draft.selectedAccounts.push(k); });
      }
      markDraft();
      renderConfig();
    });

    // 侧边栏便签：自动保存，全局共用
    const sideNoteInput = document.getElementById('side-note-input');
    sideNoteInput.addEventListener('input', () => saveSideNote(sideNoteInput.value));
    document.getElementById('note-clear').addEventListener('click', () => {
      sideNoteInput.value = '';
      saveSideNote('');
      toast('便签已清空');
    });

    const goalWrap = document.getElementById('goal-tags-wrap');
    const goalInput = document.getElementById('goal-input');
    goalWrap.addEventListener('click', e => {
      const btn = e.target.closest('button[data-goal]');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      draft.goals = draft.goals.filter(g => g !== btn.dataset.goal);
      markDraft(); renderConfig();
    });
    goalInput.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const g = normGoal(goalInput.value);
      if (!g) { toast('请输入数字目标，如 70'); return; }
      if (draft.goals.includes(g)) { toast('该目标已添加'); return; }
      draft.goals.push(g);
      goalInput.value = '';
      markDraft(); renderConfig();
    });
    document.getElementById('quick-goals').addEventListener('click', e => {
      const btn = e.target.closest('.quick-goal');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能修改配置'); return; }
      const g = btn.dataset.goal;
      if (!draft.goals.includes(g)) { draft.goals.push(g); markDraft(); renderConfig(); }
      else toast('该目标已添加');
    });

    document.getElementById('generate-btn').addEventListener('click', generateTasks);
    document.getElementById('undo-add').addEventListener('click', undoLastAdd);
    document.getElementById('clear-summary').addEventListener('click', clearSummaryLog);

    document.getElementById('reset-config').addEventListener('click', resetConfig);

    // 配置区收起/展开（状态跟随当天配置保存）
    const configToggle = document.getElementById('config-toggle');
    const configBody = document.getElementById('config-body');
    applyConfigCollapsed = function (collapsed) {
      configBody.hidden = !!collapsed;
      configToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      configToggle.title = collapsed ? '展开配置' : '收起配置';
      configToggle.querySelector('.config-toggle-text').textContent = collapsed ? '展开' : '收起';
    };
    applyConfigCollapsed(!!draft.configCollapsed);
    configToggle.addEventListener('click', () => {
      draft.configCollapsed = !draft.configCollapsed;
      applyConfigCollapsed(draft.configCollapsed);
      if (store.dates[currentDate]) store.dates[currentDate].draft = JSON.parse(JSON.stringify(draft));
      markDraft();
    });

    // 广告账户区收起/展开（状态全局持久化，刷新后保持）
    const accountToggle = document.getElementById('account-toggle');
    const accountBody = document.getElementById('account-manager');
    function applyAccountCollapsed(collapsed) {
      accountBody.hidden = !!collapsed;
      accountToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      accountToggle.title = collapsed ? '展开账户' : '收起账户';
      accountToggle.querySelector('.config-toggle-text').textContent = collapsed ? '展开' : '收起';
    }
    applyAccountCollapsed(accountCollapsed);
    accountToggle.addEventListener('click', () => {
      accountCollapsed = !accountCollapsed;
      applyAccountCollapsed(accountCollapsed);
      store.ui = store.ui || {};
      store.ui.accountCollapsed = accountCollapsed;
      save();
      updateStorageHint();
    });

    // 日报页「按日期查看」收起/展开（状态全局持久化，刷新后保持）
    const historyToggle = document.getElementById('history-toggle');
    const historyList = document.getElementById('history-list');
    const historyCard = document.getElementById('history-card');
    applyHistoryCollapsed = function (collapsed) {
      historyList.hidden = !!collapsed;
      historyCard.classList.toggle('is-collapsed', !!collapsed);
      historyToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      historyToggle.title = collapsed ? '展开按日期查看' : '收起按日期查看';
      historyToggle.querySelector('.config-toggle-text').textContent = collapsed ? '展开' : '收起';
    };
    applyHistoryCollapsed(historyCollapsed);
    historyToggle.addEventListener('click', () => {
      historyCollapsed = !historyCollapsed;
      applyHistoryCollapsed(historyCollapsed);
      store.ui = store.ui || {};
      store.ui.historyCollapsed = historyCollapsed;
      save();
      updateStorageHint();
    });

    ['filter-product', 'filter-country', 'filter-event', 'filter-status', 'search-input'].forEach(id => {
      document.getElementById(id).addEventListener('input', renderList);
      document.getElementById(id).addEventListener('change', renderList);
    });

    const tbody = document.getElementById('task-tbody');
    tbody.addEventListener('change', e => {
      if (!e.target.matches('input[type="checkbox"][data-id]')) return;
      if (readOnly) { e.target.checked = !e.target.checked; toast('查看模式不能修改任务完成状态'); return; }
      const t = findTask(e.target.dataset.id);
      if (!t) return;
      pushUndo(snapshotDate(currentDate));
      t.done = e.target.checked;
      t.doneAt = t.done ? Date.now() : null;
      save();
      renderOverview(); renderList(); renderHistory(); updateStorageHint(); syncUndoButtons();
    });
    tbody.addEventListener('click', e => {
      const btn = e.target.closest('.row-del');
      if (!btn) return;
      if (readOnly) { toast('查看模式不能删除任务'); return; }
      const rec = store.dates[currentDate];
      if (!rec) return;
      pushUndo(snapshotDate(currentDate));
      rec.tasks = rec.tasks.filter(t => t.id !== btn.dataset.id);
      decrementSummaryLog(currentDate, 1);
      save();
      renderConfigSummary(); renderOverview(); renderList(); renderHistory(); renderUacGapAlert(); updateStorageHint(); syncUndoButtons();
      toast('已删除 1 条 campaign');
    });

    document.getElementById('head-check').addEventListener('change', e => {
      bulkDone(e.target.checked);
    });
    document.getElementById('check-all').addEventListener('click', () => bulkDone(true));
    document.getElementById('uncheck-all').addEventListener('click', () => bulkDone(false));
    document.getElementById('export-csv').addEventListener('click', exportCSV);
    document.getElementById('clear-day').addEventListener('click', () => {
      const tasks = getTasks();
      if (!tasks.length) { toast('当天清单为空'); return; }
      if (!confirm(`确定清空 ${currentDate} 的 ${tasks.length} 条 campaign 吗？`)) return;
      const rec = store.dates[currentDate];
      pushUndo(snapshotDate(currentDate));
      rec.tasks = [];
      // 清除摘要与已添加标记，清空前的完整快照已入撤回栈，点「撤回」可恢复
      delete rec.summaryLog;
      delete rec.coverAdded;
      delete rec.gapAdded;
      delete rec.dailyAdded;
      save();
      renderConfig(); renderOverview(); renderList(); renderHistory(); renderUacGapAlert(); applyReadOnly(); updateStorageHint(); syncUndoButtons();
      toast('已清空本日清单，可点「撤回」恢复');
    });
    document.getElementById('list-undo').addEventListener('click', undoLastAdd);

    document.getElementById('history-list').addEventListener('click', e => {
      const copy = e.target.closest('.hi-copy');
      if (copy) {
        const text = buildReportText(copy.dataset.copy);
        if (!text) { toast('该日期暂无日报内容'); return; }
        copyText(text).then(ok => toast(ok ? '日报已复制' : '复制失败，请手动选择文本'));
        return;
      }
      const view = e.target.closest('.hi-view');
      if (view) {
        setDate(view.dataset.view, { viewOnly: true });
        switchView('today');
        return;
      }
    });

    // 日报日期与前两处联动：选日期 = 切换全局当前日期
    document.getElementById('report-prev').addEventListener('click', () => setDate(shiftDate(currentDate, -1)));
    document.getElementById('report-today').addEventListener('click', () => setDate(todayStr()));
    document.getElementById('report-date').addEventListener('change', e => {
      if (e.target.value) setDate(e.target.value);
    });
    // path 自检：写入日报当前所选日期，并即时刷新日报
    document.getElementById('report-path-checked').addEventListener('change', e => {
      const date = document.getElementById('report-date').value;
      if (!date) { toast('请先选择日报日期'); e.target.checked = false; return; }
      ensureRes(date).pathChecked = e.target.checked;
      save();
      document.getElementById('report-text').textContent = buildReportText(date);
      renderRestricted();
    });
    // 视频产出勾选 + 自由文本：写入所选日期的 reportExtra
    function updateReportExtra() {
      const date = document.getElementById('report-date').value;
      if (!date) { toast('请先选择日报日期'); return null; }
      const extra = ensureRes(date).reportExtra;
      extra.videoUpdated = document.getElementById('report-video-updated').checked;
      extra.text = document.getElementById('report-extra').value;
      save();
      document.getElementById('report-text').textContent = buildReportText(date);
      return date;
    }
    ['report-video-updated'].forEach(id => {
      document.getElementById(id).addEventListener('change', updateReportExtra);
    });
    document.getElementById('report-extra').addEventListener('input', updateReportExtra);

    // 后缀点击即复制
    document.getElementById('handle-suffix').addEventListener('click', e => {
      const text = e.currentTarget.dataset.copy || '';
      if (!text || text === '_处理—') { toast('后缀还没算出'); return; }
      copyText(text).then(ok => toast(ok ? `已复制 ${text}` : '复制失败，请手动选择'));
    });

    // 视频产出后缀 _YTB 点击即复制
    document.getElementById('ytb-suffix').addEventListener('click', e => {
      const text = e.currentTarget.dataset.copy || '';
      copyText(text).then(ok => toast(ok ? `已复制 ${text}` : '复制失败，请手动选择'));
    });

    document.getElementById('copy-report').addEventListener('click', () => {
      const text = document.getElementById('report-text').textContent;
      if (!text) { toast('暂无可复制的日报'); return; }
      copyText(text).then(ok => toast(ok ? '日报已复制' : '复制失败，请手动选择文本'));
    });

    // 处理号基准：改动后重新渲染受限页与日报
    const baseChange = () => {
      const date = document.getElementById('process-base-date').value;
      const num = parseInt(document.getElementById('process-base-number').value, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(num)) {
        toast('请填写有效基准日期和处理号'); renderProcessBase(); return;
      }
      store.settings.processBase = { date, number: num };
      save();
      renderProcessBase(); renderRestricted(); renderHistory();
    };
    document.getElementById('process-base-date').addEventListener('change', baseChange);
    document.getElementById('process-base-number').addEventListener('change', baseChange);

    // 工作天数基准：改动后重算日报的工作天数
    const workdayBaseChange = () => {
      const date = document.getElementById('workday-base-date').value;
      const num = parseInt(document.getElementById('workday-base-number').value, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(num) || num < 0) {
        toast('请填写有效基准日期和工作天数'); renderWorkdayBase(); return;
      }
      store.settings.workdayBase = { date, number: num };
      save();
      renderWorkdayBase(); renderHistory();
    };
    document.getElementById('workday-base-date').addEventListener('change', workdayBaseChange);
    document.getElementById('workday-base-number').addEventListener('change', workdayBaseChange);

    // 每日补建：改条数即时生效
    document.getElementById('view-settings').addEventListener('change', e => {
      const cnt = e.target.closest('.daily-build-count[data-key]');
      if (cnt) {
        const key = cnt.dataset.key;
        const map = dailyBuildMap();
        if (!(key in map)) return;
        const n = parseInt(cnt.value, 10);
        if (Number.isFinite(n) && n >= 1) {
          map[key] = Math.min(n, 20);
          cnt.value = map[key];
          const parts = splitBuildKey(key);
          toast(`${parts.product} · ${parts.country} 每账户每天 ${map[key]} 条`);
        } else {
          cnt.value = map[key];
        }
        store.settings.dailyBuild = map;
        save();
        renderUacGapAlert(); updateStorageHint();
      }
    });

    // 广告账户批量粘贴识别弹窗
    document.getElementById('account-bulk-paste').addEventListener('click', openBulkPaste);
    document.getElementById('bulk-paste-modal').addEventListener('click', e => {
      if (e.target === e.currentTarget || e.target.closest('#bulk-paste-close') || e.target.closest('#bulk-paste-cancel')) {
        closeBulkPaste(); return;
      }
      if (e.target.closest('#bulk-paste-confirm')) { confirmBulkPaste(); return; }
    });
    document.getElementById('bulk-paste-text').addEventListener('input', renderBulkPastePreview);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !document.getElementById('bulk-paste-modal').hidden) closeBulkPaste();
    });

    document.getElementById('view-settings').addEventListener('click', e => {
      // 每日补建规则：展开添加表单 / 取消 / 确认添加 / 删除
      if (e.target.closest('#daily-build-add-toggle')) {
        dailyAddOpen = true; renderDailyBuild();
        const sel = document.getElementById('daily-build-product');
        if (sel) sel.focus();
        return;
      }
      if (e.target.closest('#daily-build-cancel')) {
        dailyAddOpen = false; renderDailyBuild(); return;
      }
      if (e.target.closest('#daily-build-confirm')) {
        const p = (document.getElementById('daily-build-product') || {}).value;
        const c = (document.getElementById('daily-build-country') || {}).value;
        const cnt = parseInt((document.getElementById('daily-build-new-count') || {}).value, 10);
        if (!p || !c) { toast('请选择产品和国家'); return; }
        const per = Number.isFinite(cnt) && cnt >= 1 ? Math.min(cnt, 20) : 2;
        const map = dailyBuildMap();
        const key = makeBuildKey(p, c);
        if (key in map) { toast(`${p} · ${c} 的规则已存在，可直接改条数`); return; }
        map[key] = per;
        store.settings.dailyBuild = map;
        dailyAddOpen = false;
        save();
        renderDailyBuild(); renderUacGapAlert(); updateStorageHint();
        toast(`已添加 ${p} · ${c} 每账户每天 ${per} 条`);
        return;
      }
      const del = e.target.closest('.daily-build-del');
      if (del) {
        const key = del.dataset.key;
        const map = dailyBuildMap();
        delete map[key];
        store.settings.dailyBuild = map;
        save();
        renderDailyBuild(); renderUacGapAlert(); updateStorageHint();
        const parts = splitBuildKey(key);
        toast(`已删除 ${parts.product} · ${parts.country} 补建规则`);
        return;
      }
      const cChip = e.target.closest('#monitor-country-chips .chip');
      if (cChip) {
        const c = cChip.dataset.value;
        const list = Array.isArray(store.settings.monitorCountries)
          ? store.settings.monitorCountries
          : (store.settings.monitorCountries = WATCH_COUNTRIES.slice());
        const idx = list.indexOf(c);
        if (idx >= 0) list.splice(idx, 1); else list.push(c);
        save();
        renderMonitorChips();
        renderUacGapAlert();
        return;
      }
      const mChip = e.target.closest('#monitor-product-chips .chip');
      if (mChip) {
        const p = mChip.dataset.value;
        const list = store.settings.monitorProducts || (store.settings.monitorProducts = []);
        const idx = list.indexOf(p);
        if (idx >= 0) list.splice(idx, 1); else list.push(p);
        save();
        renderMonitorChips();
        renderUacGapAlert();
        renderRules();
        return;
      }
      const toggle = e.target.closest('.acc-toggle');
      if (toggle) {
        const group = toggle.closest('.account-group');
        const box = group.querySelector('.account-add');
        const willOpen = box.hidden;
        box.hidden = !willOpen;
        toggle.textContent = willOpen ? '× 收起' : '+ 添加账户';
        if (willOpen) group.querySelector('.acc-name-in').focus();
        return;
      }
      const addAcc = e.target.closest('.acc-add-btn');
      if (addAcc) { addAccount(addAcc.dataset.product, addAcc.closest('.account-group')); return; }
      const delAcc = e.target.closest('.acc-del');
      if (delAcc) { removeAccount(delAcc.dataset.product, delAcc.dataset.name); return; }
      const addBtn = e.target.closest('button[data-add]');
      if (addBtn) {
        const key = addBtn.dataset.add;
        const input = addBtn.parentElement.querySelector('input');
        addSetting(key, input.value);
        return;
      }
      const delBtn = e.target.closest('button[data-item]');
      if (delBtn) { removeSetting(delBtn.dataset.key, delBtn.dataset.item); return; }
    });
    document.getElementById('view-settings').addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.matches('.account-add input')) {
        e.preventDefault();
        const group = e.target.closest('.account-group');
        addAccount(group.querySelector('.acc-add-btn').dataset.product, group);
        return;
      }
      if (e.key !== 'Enter' || !e.target.matches('.manage-add input')) return;
      e.preventDefault();
      addSetting(e.target.dataset.key, e.target.value);
    });

    document.getElementById('export-json').addEventListener('click', () => {
      downloadBlob(new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' }), `TakeItEasy_${todayStr()}.json`);
      toast('数据已导出');
    });
    document.getElementById('import-json').addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) {
        toast('备份文件超过 20MB，无法导入');
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => { toast('读取备份文件失败'); e.target.value = ''; };
      reader.onload = () => {
        try {
          const next = sanitizeStore(JSON.parse(reader.result)); // 校验通过前不改动当前数据
          if (!confirm('导入将覆盖当前所有数据，确定继续？')) return;
          store = next;
          undoStack = []; // 撤回栈只属于旧数据，导入后清空避免污染新数据
          migrateTasks(); migrateSuffix(); migrateDailySkip();
          gapExpanded = !!(store.ui && store.ui.gapExpanded);
          accountCollapsed = !!(store.ui && store.ui.accountCollapsed);
          historyCollapsed = !!(store.ui && store.ui.historyCollapsed);
          applyAccountCollapsed(accountCollapsed);
          applyHistoryCollapsed(historyCollapsed);
          save();
          draft = normalizeDraft(store.lastDraft);
          populateFilters(); setDate(currentDate); renderManagers(); updateStorageHint();
          toast('导入成功');
        } catch (err) { toast('导入失败：' + err.message); }
        finally { e.target.value = ''; }
      };
      reader.readAsText(file);
    });
    document.getElementById('clear-data').addEventListener('click', () => {
      if (!confirm('将清空所有日期的投放记录（产品 / 国家 / 目标设置保留），确定继续？')) return;
      store.dates = {};
      undoStack = []; // 记录已清空，撤回栈同步作废，避免旧任务复活
      save();
      setDate(currentDate); renderHistory(); updateStorageHint();
      toast('投放记录已清空');
    });
  }
  function bulkDone(done) {
    if (readOnly) { toast('查看模式不能修改任务完成状态，请点「今天」返回当天'); return; }
    const list = getFilteredTasks();
    if (!list.length) { toast('当前没有可操作的 campaign'); return; }
    const changed = list.some(t => !!t.done !== !!done);
    if (!changed) { toast(done ? '已全部勾选' : '已全部取消勾选'); return; }
    const now = Date.now();
    pushUndo(snapshotDate(currentDate));
    list.forEach(t => { t.done = done; t.doneAt = done ? now : null; });
    save();
    renderOverview(); renderList(); renderHistory(); updateStorageHint(); syncUndoButtons();
    toast(done ? `已勾选 ${list.length} 条` : `已取消 ${list.length} 条`);
  }

  /* ---------------- 启动 ---------------- */
  // 单个步骤失败不应拖垮整页：逐项保护，保证按钮绑定优先、渲染尽量完成
  function safeStep(fn) { try { fn(); } catch (e) { console.error('[feichi] step failed:', e); } }
  function init() {
    // 事件绑定放最前：即使后续数据迁移/渲染出问题，按钮依然可点
    safeStep(bindEvents);
    safeStep(migrateTasks);
    safeStep(migrateSuffix);
    safeStep(migrateDailySkip);
    safeStep(updateSidebarDate);
    safeStep(renderSideNote);
    safeStep(populateFilters);
    safeStep(renderManagers);
    // 把本次初始化中恢复/迁移的数据写回本地，确保修复持久化
    safeStep(save);
    safeStep(() => setDate(currentDate)); // setDate 内部已包含 renderHistory 与只读刷新
    safeStep(updateStorageHint);
    setInterval(checkDayRollover, 30000);
  }
  init();
})();
