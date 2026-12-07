'use strict';

/* ============================================================================
 * 桌面备忘录小卡片 — 渲染层
 * 数据落在 localStorage；在 Electron 内额外获得原生导出/导入与窗口控制。
 * ========================================================================= */

(function () {
  const STORAGE_KEY = 'desktop-memo.v1';
  const CORRUPT_KEY = 'desktop-memo.v1.corrupt';
  const MAX_TITLE = 80;
  const MAX_ITEM = 200; // 单条记录字数上限
  const MAX_ITEMS = 50; // 每个标题下最多记录条数
  const CHIPBAR_MAX = 96; // 标题条最多占这么高（约三行），再多就条内滚动
  const SAVE_DELAY = 400;
  const DELETE_ARM_MS = 3000;

  const MAX_IMAGES = 12;
  const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 单张源文件上限
  const MAX_IMAGE_SIDE = 1600; // 落盘前缩放的最长边
  const IMG_QUALITY = 0.9;

  /* ----------------------------- 每日任务：规则 ----------------------------- */
  /*
   * 项目原本没有「每日任务」的既有规则，这里集中定义一套可维护的默认逻辑。
   * 想调整「当天怎么生成、重复怎么算、跨天怎么重置」，只改这一块和 buildDay()。
   */
  const DAILY_RULES = {
    // 首次进入某天：只创建当天的空容器，不凭空生成任务（避免用户没写就先有一堆待办）
    seedOnFirstVisit: false,
    // 启动 / 跨自然日时自动回到今天；历史日期仍可手动翻回去看
    openOnToday: true,
    // 同一天内标题重复 → 视为重复添加，拒绝并定位到已有那条
    dedupeByTitle: true,
    // 新的一天从「未完成、0%」开始；历史日期各自保留当时的完成状态
    resetDoneOnNewDay: true,
    // 没任务的日期不写盘，翻日历时不会攒下一堆空记录
    pruneEmptyDays: true,
  };

  const MAX_TASKS = 60; // 单日任务上限
  const MAX_TASK_TITLE = 80;
  const MAX_TASK_CONTENT = 1000;
  const WEEK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const DAY_WATCH_MS = 20000; // 跨自然日检查间隔

  /* ------------------------------- 归档：规则 ------------------------------- */
  /*
   * 归档的单位是「一个标题及其全部记录」，不是单条记录 —— 单条记录完成后
   * 仍然留在原地（勾掉划走即可），只有整块都做完了才值得从列表里挪走。
   * 想放宽/收紧这个门槛，只改 requireAllDone 与 canArchive()。
   */
  const ARCHIVE_RULES = {
    // 必须至少有一条记录：空标题归档没有意义，也容易误触
    requireAtLeastOne: true,
    // 必须全部完成：还有待处理的不允许归档
    requireAllDone: true,
    // 归档上限，避免归档区无限膨胀（到上限会提示先清理）
    cap: 100,
  };

  // 数据结构版本：v5 起有 archives 字段。旧数据没有它也能正常读
  const SCHEMA_VERSION = 5;

  const ALLOWED_IMAGE_RE = /^[a-z0-9][a-z0-9_-]{5,60}\.(png|jpg|jpeg|webp|gif|avif)$/i;
  const CLOSE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  const PLUS_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5v11M6.5 12h11"/></svg>';

  const hasNative = typeof window.memoAPI !== 'undefined';
  const native = hasNative ? window.memoAPI : null;

  /* ------------------------------- DOM 引用 ------------------------------- */

  const $ = (id) => document.getElementById(id);

  const el = {
    app: $('app'),
    banner: $('banner'),
    bannerText: $('bannerText'),
    tabMemo: $('tabMemo'),
    tabDaily: $('tabDaily'),
    tabArchive: $('tabArchive'),
    tabArchiveCount: $('tabArchiveCount'),
    chips: $('chips'),
    chipbar: $('chipbar'),
    empty: $('empty'),
    card: $('card'),
    daily: $('daily'),
    dayPrev: $('dayPrev'),
    dayNext: $('dayNext'),
    dayLabel: $('dayLabel'),
    dayDate: $('dayDate'),
    dayWeek: $('dayWeek'),
    dayTodayMark: $('dayTodayMark'),
    dayProgress: $('dayProgress'),
    dayProgressBar: $('dayProgressBar'),
    dayProgressText: $('dayProgressText'),
    tasks: $('tasks'),
    taskAdd: $('taskAdd'),
    taskTitle: $('taskTitle'),
    taskContent: $('taskContent'),
    taskCancel: $('taskCancel'),
    taskSubmit: $('taskSubmit'),
    taskAddTrigger: $('taskAddTrigger'),
    title: $('memoTitle'),
    items: $('items'),
    itemAdd: $('itemAdd'),
    itemAddInput: $('itemAddInput'),
    progress: $('progress'),
    progressBar: $('progressBar'),
    progressText: $('progressText'),
    archiveHint: $('archiveHint'),
    archiveHintText: $('archiveHintText'),
    btnArchive: $('btnArchive'),
    archive: $('archive'),
    archiveList: $('archiveList'),
    archiveEmpty: $('archiveEmpty'),
    archiveHeadCount: $('archiveHeadCount'),
    metaCreated: $('metaCreated'),
    metaUpdated: $('metaUpdated'),
    memoState: $('memoState'),
    memoStateText: $('memoStateText'),
    saveState: $('saveState'),
    saveText: $('saveText'),
    counter: $('counter'),
    toast: $('toast'),
    btnNew: $('btnNew'),
    btnEmptyNew: $('btnEmptyNew'),
    btnDelete: $('btnDelete'),
    btnExport: $('btnExport'),
    btnImport: $('btnImport'),
    btnAddImage: $('btnAddImage'),
    btnPin: $('btnPin'),
    btnMin: $('btnMin'),
    btnClose: $('btnClose'),
    btnDock: $('btnDock'),
    edgeTab: $('edgeTab'),
    importFile: $('importFile'),
    imageFile: $('imageFile'),
    imgstrip: $('imgstrip'),
    imgstripList: $('imgstripList'),
    dropzone: $('dropzone'),
    lightbox: $('lightbox'),
    lightboxImg: $('lightboxImg'),
    lightboxInfo: $('lightboxInfo'),
    btnImgDelete: $('btnImgDelete'),
    btnImgClose: $('btnImgClose'),
  };

  /* -------------------------------- 运行时状态 ------------------------------- */

  /*
   * 这里只能用字面量：emptyState()/todayStamp() 依赖下方的 pad()，
   * 模块顶层执行时它还在 TDZ 里。真正的初始值在 boot() 里由 loadState() 给出。
   */
  let state = {
    version: SCHEMA_VERSION,
    activeId: null,
    view: 'memo',
    memos: [],
    archives: [],
    daily: { activeDate: '', days: [] },
  };
  let view = 'memo'; // 'memo' | 'daily' | 'archive'，与 state.view 同步
  let storageOk = true;
  let dayTicker = null;
  let lastSeenDay = '';
  let saveTimer = null;
  let deleteArmTimer = null;
  let itemArmTimer = null;
  let imageArmTimer = null;
  let taskArmTimer = null;
  let archiveArmTimer = null;
  /** 归档里展开着的条目（只存内存，重绘后保持展开状态） */
  const openArchives = new Set();
  let toastTimer = null;
  let limitToastAt = 0;
  let bootNotice = null;
  let lightboxIndex = -1;
  let dragDepth = 0;

  /* 贴边自动隐藏：收起时长、指针离开的余量 */
  const LEAVE_COLLAPSE = 420; // 指针移出面板后多久收起（留出划回来 / 看最后一行的时间）
  const BLUR_COLLAPSE = 1400; // 窗口失焦后多久收起（指针多半已经不在面板里）
  const TYPING_GRACE = 1800; // 指针在外但正在打字：等停手再收，别把写到一半的内容藏起来
  const SLIDE_MS = 260; // 与 --duration-slide 对齐，留 20ms 余量

  const dock = {
    side: null,
    collapsed: false,
    minimized: false, // 由主进程带过来：渲染层自己看不出窗口被最小化
    animating: false,
    waking: false, // 正在执行展开，避免连点触发多次
    epoch: 0, // 收起/展开的轮次；被新动作打断时旧流程自动作废
    busy: 0,
    timer: null,
    pointerTick: 0,
    lastActive: Date.now(),
    lastTyped: 0,
    bootedAt: 0,
  };

  /**
   * 每条记录自己的状态（只存在内存里，不写进数据结构）：
   *   saved   已写入本地
   *   pending 有改动，等防抖落盘
   *   error   写盘失败
   *   temp    本地存储不可用
   */
  const recordStates = new Map(); // memo.id -> { kind, at }
  const RECORD_STATE_TEXT = {
    saved: '已保存',
    pending: '待保存',
    error: '保存失败',
    temp: '临时模式',
  };

  /* --------------------------------- 工具 --------------------------------- */

  const pad = (n) => String(n).padStart(2, '0');

  function uid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return 'm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function fmtDateTime(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    const md = pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const prefix = d.getFullYear() === new Date().getFullYear() ? md : d.getFullYear() + '-' + md;
    return prefix + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fmtClock(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /** Date -> 'YYYY-MM-DD'。用本地时区拼，不用 toISOString（那会按 UTC 算，跨零点会错一天） */
  function stampOf(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function todayStamp() {
    return stampOf(new Date());
  }

  /** 'YYYY-MM-DD' -> 当天 00:00 的 Date；格式或日期非法返回 null */
  function parseDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [y, m, d] = value.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const date = new Date(y, m - 1, d);
    const valid =
      date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
    return valid ? date : null;
  }

  function isDateKey(value) {
    return Boolean(parseDateKey(value));
  }

  function displayTitle(memo) {
    const t = (memo.title || '').trim();
    return t || '无标题备忘录';
  }

  /* --------------------------------- 提示 --------------------------------- */

  function toast(message, tone) {
    el.toast.textContent = message;
    el.toast.dataset.tone = tone === 'error' ? 'error' : 'info';
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 2600);
  }

  function showBanner(message) {
    el.bannerText.textContent = message;
    el.banner.hidden = false;
  }

  function hideBanner() {
    el.banner.hidden = true;
  }

  /* ------------------------------- 存储与数据 ------------------------------- */

  function canUseStorage() {
    try {
      const probe = '__memo_probe__';
      window.localStorage.setItem(probe, '1');
      window.localStorage.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  }

  function normalizeImage(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const file =
      typeof raw.file === 'string' && ALLOWED_IMAGE_RE.test(raw.file) ? raw.file : '';
    const data =
      typeof raw.data === 'string' && raw.data.startsWith('data:image/') ? raw.data : '';
    if (!file && !data) return null;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      file: file || undefined,
      data: data || undefined,
      mime: typeof raw.mime === 'string' ? raw.mime : '',
      width: Number.isFinite(raw.width) ? raw.width : 0,
      height: Number.isFinite(raw.height) ? raw.height : 0,
      bytes: Number.isFinite(raw.bytes) ? raw.bytes : 0,
    };
  }

  /**
   * 记录（标题下的一条）
   * 状态只有两种：done = 已处理，todo = 待处理
   */
  function normalizeItem(raw, fallbackAt) {
    if (!raw || typeof raw !== 'object') return null;

    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_ITEM) : '';
    if (!text) return null;

    const created = Number.isFinite(raw.createdAt) ? raw.createdAt : fallbackAt;
    const updated = Number.isFinite(raw.updatedAt) ? raw.updatedAt : created;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      text,
      done: raw.done === true,
      createdAt: created,
      updatedAt: Math.max(updated, created),
    };
  }

  /** 老数据（v1/v2 的正文）按行拆成记录，不丢内容 */
  function itemsFromLegacy(content, at) {
    if (typeof content !== 'string' || !content.trim()) return [];
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, MAX_ITEMS)
      .map((text) =>
        normalizeItem({ text, done: false, createdAt: at, updatedAt: at }, at)
      )
      .filter(Boolean);
  }

  function normalizeMemo(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const title = typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE) : '';
    const images = Array.isArray(raw.images)
      ? raw.images.map(normalizeImage).filter(Boolean).slice(0, MAX_IMAGES)
      : [];

    const created = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
    const updated = Number.isFinite(raw.updatedAt) ? raw.updatedAt : created;

    const items = Array.isArray(raw.items)
      ? raw.items
          .map((it) => normalizeItem(it, updated))
          .filter(Boolean)
          .slice(0, MAX_ITEMS)
      : itemsFromLegacy(raw.content, updated);

    if (!title.trim() && !items.length && !images.length) return null;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      title,
      items,
      images,
      createdAt: created,
      updatedAt: Math.max(updated, created),
    };
  }

  /* ------------------------------ 每日任务：数据 ------------------------------ */

  /**
   * 一条每日任务。
   *   title    必填；旧数据里若是 text 字段也认，方便从备忘录记录迁移
   *   content  可选补充说明
   *   done     完成状态
   *   date     归属日期 'YYYY-MM-DD'（存在任务上，导出/合并时不依赖外层）
   *   progress 0-100；没有这个字段就留 null，渲染时按 done 取 0/100
   */
  function normalizeTask(raw, date, fallbackAt) {
    if (!raw || typeof raw !== 'object') return null;

    const rawTitle =
      typeof raw.title === 'string' ? raw.title : typeof raw.text === 'string' ? raw.text : '';
    const title = rawTitle.trim().slice(0, MAX_TASK_TITLE);
    if (!title) return null;

    const content = typeof raw.content === 'string' ? raw.content.slice(0, MAX_TASK_CONTENT) : '';
    const created = Number.isFinite(raw.createdAt) ? raw.createdAt : fallbackAt;
    const updated = Number.isFinite(raw.updatedAt) ? raw.updatedAt : created;
    const progress = Number.isFinite(raw.progress)
      ? Math.min(100, Math.max(0, Math.round(raw.progress)))
      : null;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      title,
      content,
      done: raw.done === true,
      date: isDateKey(raw.date) ? raw.date : date,
      progress,
      createdAt: created,
      updatedAt: Math.max(updated, created),
    };
  }

  /** 一天 = 一个 date + 当天任务列表；任务 id 重复时保留第一条 */
  function normalizeDay(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const date = isDateKey(raw.date) ? raw.date : null;
    if (!date) return null;

    const created = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
    const updated = Number.isFinite(raw.updatedAt) ? raw.updatedAt : created;

    const seen = new Set();
    const tasks = [];
    if (Array.isArray(raw.tasks)) {
      for (const item of raw.tasks) {
        const task = normalizeTask(item, date, created);
        if (!task || seen.has(task.id)) continue;
        seen.add(task.id);
        tasks.push(task);
        if (tasks.length >= MAX_TASKS) break;
      }
    }

    return { date, tasks, createdAt: created, updatedAt: Math.max(updated, created) };
  }

  /** 旧数据没有 daily 字段时返回空壳，不报错也不影响 memo */
  function normalizeDaily(raw) {
    const days = [];
    const seen = new Set();
    if (raw && Array.isArray(raw.days)) {
      for (const item of raw.days) {
        const day = normalizeDay(item);
        if (!day || seen.has(day.date)) continue;
        seen.add(day.date);
        days.push(day);
      }
    }
    // 新的在前，导出/导入时顺序稳定
    days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

    const activeDate = isDateKey(raw && raw.activeDate) ? raw.activeDate : todayStamp();
    return { activeDate, days };
  }

  /* ------------------------------ 归档：数据 ------------------------------ */

  /**
   * 归档条目 = 一个完整的标题快照 + 归档时间。
   * 保留原 memo 的 id、记录 id、图片引用，恢复时才能原样放回，
   * 也保证「归档 → 恢复」不产生任何数据变形。
   */
  function normalizeArchive(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const memo = normalizeMemo(raw);
    if (!memo) return null;
    const archivedAt = Number.isFinite(raw.archivedAt) ? raw.archivedAt : memo.updatedAt;
    return { ...memo, archivedAt };
  }

  function normalizeArchives(raw) {
    const list = [];
    const seen = new Set();
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const arc = normalizeArchive(item);
        if (!arc || seen.has(arc.id)) continue;
        seen.add(arc.id);
        list.push(arc);
        if (list.length >= ARCHIVE_RULES.cap) break;
      }
    }
    // 最近归档的在前
    list.sort((a, b) => b.archivedAt - a.archivedAt);
    return list;
  }

  function normalizeView(value) {
    if (value === 'daily') return 'daily';
    if (value === 'archive') return 'archive';
    return 'memo';
  }

  function emptyState() {
    return {
      version: SCHEMA_VERSION,
      activeId: null,
      view: 'memo',
      memos: [],
      archives: [],
      daily: { activeDate: todayStamp(), days: [] },
    };
  }

  function setStateFromMemos(memos, preferredId, daily, preferredView, archives) {
    const seen = new Set();
    const unique = [];
    for (const m of memos) {
      if (!m || seen.has(m.id)) continue;
      seen.add(m.id);
      unique.push(m);
    }
    unique.sort((a, b) => b.createdAt - a.createdAt);
    const activeId =
      preferredId && unique.some((m) => m.id === preferredId)
        ? preferredId
        : unique.length
        ? unique[0].id
        : null;
    return {
      version: SCHEMA_VERSION,
      activeId,
      view: normalizeView(preferredView),
      memos: unique,
      archives: archives || [],
      daily: daily || { activeDate: todayStamp(), days: [] },
    };
  }

  function quarantineCorrupt(raw) {
    try {
      window.localStorage.setItem(CORRUPT_KEY, raw);
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* 备份失败也继续，至少不要让应用起不来 */
    }
  }

  function loadState() {
    if (!canUseStorage()) {
      storageOk = false;
      return emptyState();
    }

    let raw = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      storageOk = false;
      return emptyState();
    }

    if (!raw) return emptyState();

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      quarantineCorrupt(raw);
      bootNotice = '本地数据已损坏，已备份并重置';
      return emptyState();
    }

    if (!parsed || typeof parsed !== 'object') {
      quarantineCorrupt(raw);
      bootNotice = '本地数据格式异常，已备份并重置';
      return emptyState();
    }

    // memos / daily / archives 任一存在就算可读：
    // 兼容只有备忘录的旧数据、只有任务的备份，以及只有归档的备份
    const hasMemos = Array.isArray(parsed.memos);
    const hasDaily = parsed.daily && Array.isArray(parsed.daily.days);
    const hasArchives = Array.isArray(parsed.archives);
    if (!hasMemos && !hasDaily && !hasArchives) {
      quarantineCorrupt(raw);
      bootNotice = '本地数据格式异常，已备份并重置';
      return emptyState();
    }

    const memos = hasMemos ? parsed.memos.map(normalizeMemo).filter(Boolean) : [];
    return setStateFromMemos(
      memos,
      parsed.activeId,
      normalizeDaily(parsed.daily),
      parsed.view,
      normalizeArchives(parsed.archives)
    );
  }

  /**
   * 写盘。返回 { ok, reason }
   * reason: 'unavailable' 浏览器禁用存储 | 'quota' 空间不足
   */
  function persist() {
    if (!canUseStorage()) {
      storageOk = false;
      return { ok: false, reason: 'unavailable' };
    }

    try {
      pruneEmptyDays();
      // 归档被恢复 / 删除后，展开集合里不该留下死 id
      if (openArchives.size) {
        for (const id of openArchives) {
          if (!state.archives.some((a) => a.id === id)) openArchives.delete(id);
        }
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageOk = true;
      return { ok: true };
    } catch (error) {
      storageOk = false;
      const quota =
        error &&
        (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');
      return { ok: false, reason: quota ? 'quota' : 'unavailable' };
    }
  }

  /* ------------------------------- 保存状态机 ------------------------------- */

  function setStatus(kind, text) {
    el.saveState.dataset.state = kind;
    el.saveText.textContent = text;
    el.saveState.disabled = kind !== 'error';
    el.saveState.title =
      kind === 'error' ? '点击重试保存' : kind === 'warn' ? '数据未能写入本地存储' : '';
  }

  function flushSave(options) {
    const silent = options && options.silent;
    const id = state.activeId;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }

    const result = persist();

    if (result.ok) {
      hideBanner();
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      setRecordState(id, 'saved');
      if (!silent && options && options.announce) toast('已保存到本地');
      return true;
    }

    if (result.reason === 'unavailable') {
      showBanner('当前为临时模式，关闭后数据会丢失');
      setStatus('warn', '临时模式 · 未写入本地');
      setRecordState(id, 'temp');
    } else {
      showBanner('本地存储空间不足，本次修改未能保存');
      setStatus('error', '保存失败 · 点此重试');
      setRecordState(id, 'error');
      if (!silent) toast('保存失败：本地存储空间不足', 'error');
    }
    return false;
  }

  function scheduleSave() {
    const id = state.activeId;
    setStatus('saving', '保存中…');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const result = persist();
      if (result.ok) {
        hideBanner();
        setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
        setRecordState(id, 'saved');
      } else if (result.reason === 'unavailable') {
        showBanner('当前为临时模式，关闭后数据会丢失');
        setStatus('warn', '临时模式 · 未写入本地');
        setRecordState(id, 'temp');
      } else {
        showBanner('本地存储空间不足，本次修改未能保存');
        setStatus('error', '保存失败 · 点此重试');
        setRecordState(id, 'error');
        toast('保存失败：本地存储空间不足', 'error');
      }
    }, SAVE_DELAY);
  }

  /* ------------------------------ 每条记录的状态 ------------------------------ */

  /** 取某条记录的状态；没有记录过就视为「已保存」（数据本来就是从本地读出来的） */
  function recordStateOf(id) {
    const known = id ? recordStates.get(id) : null;
    if (known) return known;

    const memo = id ? state.memos.find((m) => m.id === id) : null;
    return { kind: 'saved', at: memo ? memo.updatedAt : Date.now() };
  }

  function recordStateText(id, withTime) {
    const s = recordStateOf(id);
    if (s.kind === 'saved') return withTime ? '已保存 · ' + fmtClock(s.at) : '已保存';
    return RECORD_STATE_TEXT[s.kind] || '未知状态';
  }

  function chipOf(id) {
    const chips = el.chips.children;
    for (let i = 0; i < chips.length; i += 1) {
      if (chips[i].dataset.id === id) return chips[i];
    }
    return null;
  }

  /** 只刷新某一条 chip 上的状态点与提示文字，不重建整个列表（打字时不打断尾部标题） */
  function paintChipState(id) {
    const chip = chipOf(id);
    if (!chip) return;
    const memo = state.memos.find((m) => m.id === id);
    if (!memo) return;

    const dot = chip.querySelector('.chip-dot');
    if (dot) dot.dataset.state = recordStateOf(id).kind;

    const { done, total } = itemStats(memo);
    const progress = total ? done + '/' + total + ' 已处理 · ' : '';
    const label = displayTitle(memo) + ' · ' + progress + recordStateText(id, true);
    chip.title = label;
    chip.setAttribute('aria-label', label);
  }

  /** 刷新卡片底部这条记录的状态文字 */
  function paintRecordState(id) {
    const s = recordStateOf(id);
    el.memoState.dataset.state = s.kind;
    el.memoStateText.textContent = recordStateText(id, false);
    el.memoState.disabled = s.kind !== 'error';
    el.memoState.title =
      s.kind === 'error'
        ? '这条没能写入本地，点此重试'
        : s.kind === 'pending'
        ? '改动正在等待写入本地'
        : s.kind === 'temp'
        ? '本地存储不可用，关闭后这条会丢失'
        : '已写入本地';
  }

  function setRecordState(id, kind) {
    if (!id) return;
    if (!state.memos.some((m) => m.id === id)) return;
    recordStates.set(id, { kind, at: Date.now() });
    paintChipState(id);
    if (id === state.activeId) paintRecordState(id);
  }

  /* --------------------------------- 渲染 --------------------------------- */

  /* ------------------------------ 每日任务：读写 ------------------------------ */

  /** 只保留有任务的日期和当前正在看的这一天，翻日历不会攒下空记录 */
  function pruneEmptyDays() {
    if (!DAILY_RULES.pruneEmptyDays) return;
    const active = state.daily.activeDate;
    state.daily.days = state.daily.days.filter(
      (day) => day.tasks.length > 0 || day.date === active
    );
  }

  /**
   * 新建一天的唯一入口。DAILY_RULES.seedOnFirstVisit / resetDoneOnNewDay 的落点：
   * 以后要预置「每天固定任务」，在这里按 date 生成即可，并统一 done=false、progress=0。
   */
  function buildDay(date) {
    const now = Date.now();
    return { date, tasks: [], createdAt: now, updatedAt: now };
  }

  function findDay(date) {
    return state.daily.days.find((d) => d.date === date) || null;
  }

  function ensureDay(date) {
    let day = findDay(date);
    if (!day) {
      day = buildDay(date);
      state.daily.days.push(day);
    }
    return day;
  }

  function currentDay() {
    return ensureDay(state.daily.activeDate);
  }

  /** 已有进度就沿用；完成态一律 100%，未完成且没有进度就是 0% */
  function taskProgress(task) {
    if (!task) return 0;
    if (task.done) return 100;
    if (Number.isFinite(task.progress)) {
      return Math.max(0, Math.min(100, Math.round(task.progress)));
    }
    return 0;
  }

  function paintDayNav() {
    const date = state.daily.activeDate;
    const d = parseDateKey(date) || new Date();
    const year = d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '年';
    el.dayDate.textContent = year + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    el.dayWeek.textContent = WEEK_NAMES[d.getDay()];

    const isToday = date === todayStamp();
    el.dayTodayMark.hidden = !isToday;
    el.dayLabel.title = isToday ? '今天' : '回到今天';
  }

  function paintDayProgress(day) {
    const total = day.tasks.length;
    const done = day.tasks.filter((t) => t.done).length;

    el.counter.textContent = total + ' 条任务';

    if (!total) {
      el.dayProgress.hidden = true;
      return;
    }

    el.dayProgress.hidden = false;
    el.dayProgressBar.style.width = Math.round((done / total) * 100) + '%';
    el.dayProgressText.textContent = done + '/' + total + ' 已完成';
  }

  function paintTaskProgress(row, task) {
    const pct = taskProgress(task);
    const fill = row.querySelector('.task-bar-fill');
    const label = row.querySelector('.task-pct');
    const bar = row.querySelector('.task-bar');
    if (fill) fill.style.width = pct + '%';
    if (label) label.textContent = pct + '%';
    if (bar) bar.setAttribute('aria-valuenow', String(pct));
  }

  function buildTaskRow(task) {
    const li = document.createElement('li');
    li.className = 'task';
    li.dataset.id = task.id;
    li.dataset.state = task.done ? 'done' : 'todo';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'item-toggle';
    toggle.dataset.action = 'toggle';
    toggle.setAttribute('role', 'checkbox');
    toggle.setAttribute('aria-checked', String(task.done));
    toggle.setAttribute(
      'aria-label',
      (task.done ? '标记为未完成：' : '标记为已完成：') + task.title
    );
    toggle.innerHTML = CHECK_ICON;

    const main = document.createElement('div');
    main.className = 'task-main';

    const title = document.createElement('textarea');
    title.className = 'task-title';
    title.rows = 1;
    title.value = task.title;
    title.maxLength = MAX_TASK_TITLE;
    title.wrap = 'soft';
    title.autocomplete = 'off';
    title.spellcheck = false;
    title.dataset.action = 'title';
    title.setAttribute('aria-label', '任务标题');

    const content = document.createElement('textarea');
    content.className = 'task-content';
    content.rows = 1;
    content.value = task.content;
    content.maxLength = MAX_TASK_CONTENT;
    content.wrap = 'soft';
    content.autocomplete = 'off';
    content.spellcheck = false;
    content.placeholder = '补充内容（可选）';
    content.dataset.action = 'content';
    content.setAttribute('aria-label', '任务内容');

    const meta = document.createElement('div');
    meta.className = 'task-meta';

    const bar = document.createElement('div');
    bar.className = 'task-bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');

    const fill = document.createElement('div');
    fill.className = 'task-bar-fill';
    bar.appendChild(fill);

    const pct = document.createElement('span');
    pct.className = 'task-pct';

    meta.append(bar, pct);
    main.append(title, content, meta);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'item-del';
    del.dataset.action = 'delete';
    del.title = '删除这条任务';
    del.innerHTML = CLOSE_ICON;

    li.append(toggle, main, del);
    paintTaskProgress(li, task);
    return li;
  }

  function renderDaily() {
    const day = currentDay();
    paintDayNav();

    const frag = document.createDocumentFragment();
    if (!day.tasks.length) {
      const hint = document.createElement('li');
      hint.className = 'hint';
      hint.textContent =
        state.daily.activeDate === todayStamp() ? '今天还没有任务' : '这一天没有任务';
      frag.appendChild(hint);
    } else {
      for (const task of day.tasks) frag.appendChild(buildTaskRow(task));
    }
    el.tasks.replaceChildren(frag);

    paintDayProgress(day);

    // 行进了文档才知道折行高度；下一帧再量一次，滚动条出现后宽度会少 6px
    el.tasks
      .querySelectorAll('.task-title, .task-content')
      .forEach((field) => fitField(field));
    requestAnimationFrame(() => {
      el.tasks
        .querySelectorAll('.task-title, .task-content')
        .forEach((field) => fitField(field));
    });
  }

  function getActive() {
    return state.memos.find((m) => m.id === state.activeId) || null;
  }

  function renderChips() {
    const frag = document.createDocumentFragment();

    for (const memo of state.memos) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.dataset.id = memo.id;

      const dot = document.createElement('span');
      dot.className = 'chip-dot';
      dot.dataset.state = recordStateOf(memo.id).kind;

      const label = document.createElement('span');
      label.className = 'chip-label';
      label.textContent = displayTitle(memo);

      btn.append(dot, label);

      if (!(memo.title || '').trim()) btn.classList.add('chip--empty');
      if (memo.id === state.activeId) btn.setAttribute('aria-current', 'true');

      const stats = itemStats(memo);
      const hint =
        displayTitle(memo) +
        ' · ' +
        (stats.total ? stats.done + '/' + stats.total + ' 已处理 · ' : '') +
        recordStateText(memo.id, true);
      btn.title = hint;
      btn.setAttribute('aria-label', hint);

      frag.appendChild(btn);
    }

    el.chips.replaceChildren(frag);

    // 标题可能换行排布：切到某个标题时把它滚进可视区域
    const active = el.chips.querySelector('[aria-current="true"]');
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /**
   * 标题换行后的高度收敛。
   *
   * 只按「完整的行」来定高：直接把 max-height 卡在 96px，遇到两行折行的标题
   * 会把最后一行切掉半截，看起来像渲染坏了。这里量出每一行的底边，取不超过
   * 上限的最后一条整行，剩下的交给滚动。
   */
  function snapChipbar() {
    const box = el.chips;
    // 不在可见视图里（每日 / 归档）时量不到，等切回来再算
    if (!box || !box.offsetParent) return;

    box.style.maxHeight = '';
    if (box.scrollHeight <= CHIPBAR_MAX + 1) return; // 没超，自适应高度

    const base = box.getBoundingClientRect().top;
    const rows = new Map(); // 行顶 → 该行底边
    box.querySelectorAll('.chip').forEach((chip) => {
      const r = chip.getBoundingClientRect();
      const top = Math.round(r.top - base);
      rows.set(top, Math.max(rows.get(top) || 0, Math.round(r.bottom - base)));
    });

    const bottoms = Array.from(rows.values()).sort((a, b) => a - b);
    let fit = 0;
    for (const bottom of bottoms) {
      if (bottom > CHIPBAR_MAX) break;
      fit = bottom;
    }
    // 极端情况：单个标题高过上限，没有整行可放，退化成按上限裁切
    if (!fit) fit = CHIPBAR_MAX;

    box.style.maxHeight = fit + 1 + 'px'; // +1 补容器下内边距

    // 收敛后当前标题可能被滚出视野
    const active = box.querySelector('[aria-current="true"]');
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function updateMeta(memo) {
    if (!memo) return;
    el.metaCreated.textContent = '创建 ' + fmtDateTime(memo.createdAt);
    el.metaUpdated.textContent = '更新 ' + fmtDateTime(memo.updatedAt);
  }

  /** 这个标题下「已处理 / 总数」的进度 */
  function itemStats(memo) {
    const items = (memo && memo.items) || [];
    const done = items.filter((it) => it.done).length;
    return { total: items.length, done };
  }

  function updateProgress(memo) {
    const { total, done } = itemStats(memo);

    el.counter.textContent = total + ' 条记录';

    if (!total) {
      el.progress.hidden = true;
      return;
    }

    el.progress.hidden = false;
    const pct = Math.round((done / total) * 100);
    el.progressBar.style.width = pct + '%';
    el.progressText.textContent = done + '/' + total + ' 已处理';
  }

  function resetDeleteArm() {
    clearTimeout(deleteArmTimer);
    deleteArmTimer = null;
    el.btnDelete.classList.remove('is-arming');
    el.btnDelete.textContent = '删除';
    el.btnDelete.title = '删除这个标题及其记录';
  }

  function render() {
    const isDaily = view === 'daily';
    const isArchive = view === 'archive';

    el.daily.hidden = !isDaily;
    el.archive.hidden = !isArchive;
    el.tabMemo.setAttribute('aria-selected', String(view === 'memo'));
    el.tabDaily.setAttribute('aria-selected', String(isDaily));
    el.tabArchive.setAttribute('aria-selected', String(isArchive));
    paintArchiveCount();

    if (isDaily || isArchive) {
      // 任务视图、归档视图不参与备忘录那套显隐，统一收起来，避免两层内容叠在窗口里
      el.card.hidden = true;
      el.chipbar.hidden = true;
      el.empty.hidden = true;
      resetDeleteArm();
      resetItemArm();
      resetImageArm();
      resetArchiveArm();
      closeLightbox();
      if (isDaily) renderDaily();
      else renderArchive();
      return;
    }

    const memo = getActive();

    renderChips();
    resetDeleteArm();
    resetItemArm();
    resetImageArm();
    resetArchiveArm();
    closeLightbox();

    if (!memo) {
      el.card.hidden = true;
      el.chipbar.hidden = true;
      el.empty.hidden = false;
      el.archiveHint.hidden = true;
      el.title.value = '';
      el.items.replaceChildren();
      el.progress.hidden = true;
      el.itemAddInput.value = '';
      renderImages(null);
      el.counter.textContent = '0 条记录';
      setStatus('idle', '已就绪');
      return;
    }

    el.empty.hidden = true;
    el.chipbar.hidden = false;
    el.card.hidden = false;
    el.title.value = memo.title;
    renderItems(memo);
    renderImages(memo);
    updateMeta(memo);
    paintRecordState(memo.id);
    updateProgress(memo);
    paintArchiveHint(memo);
    fitAllFields();
    snapChipbar();
  }

  /* -------------------------------- 文本折行 -------------------------------- */

  /**
   * 文本域按内容长高：先归零再读 scrollHeight，删字后高度才会回缩。
   * 元素不可见时 scrollHeight 为 0，跳过即可，等可见后的下一次 render / resize 再算。
   * 传了 cap 就封顶：超出部分在框内滚动，不把下面的内容顶出窗口。
   */
  function fitField(field, cap) {
    if (!field) return;
    field.style.height = 'auto';
    const next = field.scrollHeight;
    if (!next) return;
    const height = cap ? Math.min(next, cap) : next;
    field.style.height = height + 'px';
    field.style.overflowY = next > height + 1 ? 'auto' : 'hidden';

    // 正在输入的那一行变高后，把它跟到列表可见区域内，光标不会跑到视口外
    if (document.activeElement === field) {
      const list = field.closest('.items');
      if (!list) return;
      const box = field.getBoundingClientRect();
      const pane = list.getBoundingClientRect();
      if (box.bottom > pane.bottom) list.scrollTop += box.bottom - pane.bottom + 6;
    }
  }

  function lineHeightOf(field) {
    const lh = parseFloat(getComputedStyle(field).lineHeight);
    return Number.isFinite(lh) && lh > 0 ? lh : 18;
  }

  /** 上下内边距：封顶高度要按整行对齐，不然最后一行会被切掉半截 */
  function padOf(field) {
    const cs = getComputedStyle(field);
    return (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  }

  function snapToLines(field, height) {
    const lh = lineHeightOf(field);
    const pad = padOf(field);
    const lines = Math.max(1, Math.floor((height - pad) / lh));
    return lines * lh + pad;
  }

  /**
   * 标题封顶：最多占卡片高度的 50%，并给记录区/新增行/页脚留出 150px；
   * 极小窗口下也至少留 2 行标题，超出部分让标题框自己滚动。
   */
  function titleCap() {
    const lh = lineHeightOf(el.title);
    const card = el.card.clientHeight;
    if (!card) return Infinity;
    const raw = Math.max(lh * 2 + 6, Math.min(Math.round(card * 0.5), card - 150));
    return snapToLines(el.title, raw);
  }

  function fitTitle() {
    fitField(el.title, el.card.clientHeight ? titleCap() : null);
  }

  /** 新增框最多 4 行：粘贴超长内容时框内滚动，提示语和页脚不会被顶走 */
  function fitAdd() {
    const field = el.itemAddInput;
    fitField(field, lineHeightOf(field) * 4 + padOf(field));
  }

  function fitAllFields() {
    fitTitle();
    fitAdd();
    el.items.querySelectorAll('.item-text').forEach((field) => fitField(field));
  }

  /* -------------------------------- 记录列表 -------------------------------- */

  const CHECK_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l3.6 3.6L18 7.8"/></svg>';

  function buildItemRow(item) {
    const li = document.createElement('li');
    li.className = 'item';
    li.dataset.id = item.id;
    li.dataset.state = item.done ? 'done' : 'todo';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'item-toggle';
    toggle.dataset.action = 'toggle';
    toggle.setAttribute('role', 'checkbox');
    toggle.setAttribute('aria-checked', String(item.done));
    toggle.setAttribute(
      'aria-label',
      (item.done ? '标记为待处理：' : '标记为已处理：') + item.text
    );
    toggle.innerHTML = CHECK_ICON;

    const text = document.createElement('textarea');
    text.className = 'item-text';
    text.rows = 1;
    text.value = item.text;
    text.maxLength = MAX_ITEM;
    text.wrap = 'soft';
    text.autocomplete = 'off';
    text.spellcheck = false;
    text.dataset.action = 'text';
    text.setAttribute('aria-label', '记录内容');

    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'badge';
    badge.dataset.action = 'toggle';
    badge.dataset.state = item.done ? 'done' : 'todo';
    badge.textContent = item.done ? '已处理' : '待处理';
    badge.title = item.done ? '点击改回待处理' : '点击标记为已处理';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'item-del';
    del.dataset.action = 'delete';
    del.title = '删除这条记录';
    del.innerHTML = CLOSE_ICON;

    li.append(toggle, text, badge, del);
    return li;
  }

  function renderItems(memo) {
    const items = memo ? memo.items || [] : [];
    const frag = document.createDocumentFragment();

    if (!items.length) {
      const hint = document.createElement('li');
      hint.className = 'hint';
      hint.textContent = '还没有记录，在下面添加一条';
      frag.appendChild(hint);
    } else {
      for (const item of items) frag.appendChild(buildItemRow(item));
    }

    el.items.replaceChildren(frag);

    // 行插入文档后才知道实际折行高度：逐行量一次，多行记录不会被压成一行
    el.items.querySelectorAll('.item-text').forEach((field) => fitField(field));

    // 列表变高会出现滚动条，可用宽度少 6px，可能多折一行：下一帧再量一遍
    requestAnimationFrame(() => {
      el.items.querySelectorAll('.item-text').forEach((field) => fitField(field));
    });
  }

  function itemRowOf(id) {
    const rows = el.items.children;
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].dataset.id === id) return rows[i];
    }
    return null;
  }

  function resetItemArm() {
    clearTimeout(itemArmTimer);
    itemArmTimer = null;
    el.items.querySelectorAll('.item-del.is-arming').forEach((btn) => {
      btn.classList.remove('is-arming');
      btn.innerHTML = CLOSE_ICON;
    });
  }

  function toggleItem(id) {
    const memo = getActive();
    if (!memo) return;
    const item = memo.items.find((it) => it.id === id);
    if (!item) return;

    item.done = !item.done;
    item.updatedAt = Date.now();
    memo.updatedAt = item.updatedAt;

    const row = itemRowOf(id);
    if (row) {
      row.dataset.state = item.done ? 'done' : 'todo';
      const toggle = row.querySelector('.item-toggle');
      const badge = row.querySelector('.badge');
      if (toggle) {
        toggle.setAttribute('aria-checked', String(item.done));
        toggle.setAttribute('aria-label',
          (item.done ? '标记为待处理：' : '标记为已处理：') + item.text);
      }
      if (badge) {
        badge.dataset.state = item.done ? 'done' : 'todo';
        badge.textContent = item.done ? '已处理' : '待处理';
        badge.title = item.done ? '点击改回待处理' : '点击标记为已处理';
      }
    }

    updateMeta(memo);
    updateProgress(memo);
    paintArchiveHint(memo);
    paintChipState(memo.id);
    flushSave();
  }

  function deleteItem(id, btn) {
    const memo = getActive();
    if (!memo) return;
    const index = memo.items.findIndex((it) => it.id === id);
    if (index < 0) return;

    if (!btn.classList.contains('is-arming')) {
      resetItemArm();
      btn.classList.add('is-arming');
      btn.textContent = '确认';
      itemArmTimer = setTimeout(resetItemArm, DELETE_ARM_MS);
      return;
    }

    resetItemArm();
    memo.items.splice(index, 1);
    memo.updatedAt = Date.now();

    renderItems(memo);
    updateMeta(memo);
    updateProgress(memo);
    paintArchiveHint(memo);
    paintChipState(memo.id);
    flushSave();
    toast('已删除一条记录');
  }

  function addItem(text) {
    const memo = getActive();
    if (!memo) return false;
    const value = String(text || '').trim();
    if (!value) return false;

    if (memo.items.length >= MAX_ITEMS) {
      toast('一个标题最多 ' + MAX_ITEMS + ' 条记录', 'error');
      return false;
    }

    const now = Date.now();
    memo.items.push({
      id: uid(),
      text: value.slice(0, MAX_ITEM),
      done: false,
      createdAt: now,
      updatedAt: now,
    });
    memo.updatedAt = now;

    renderItems(memo);
    updateMeta(memo);
    updateProgress(memo);
    paintArchiveHint(memo);
    paintChipState(memo.id);
    flushSave();
    el.items.scrollTop = el.items.scrollHeight;
    return true;
  }

  /* --------------------------------- 图片 --------------------------------- */

  function imgSrc(img) {
    if (!img) return '';
    if (img.data) return img.data;
    if (img.file) return 'memo-img://local/' + encodeURIComponent(img.file);
    return '';
  }

  function fmtBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  function extForMime(mime) {
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/gif') return 'gif';
    if (mime === 'image/avif') return 'avif';
    return 'png';
  }

  function newImageName(ext) {
    return uid().replace(/-/g, '').slice(0, 24) + '.' + ext;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), type, quality);
      } catch {
        resolve(null);
      }
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBytes(dataUrl) {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /** 缩放并重新编码，控制落盘体积；无法解码时返回 null */
  async function downscaleImage(blob) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      return null;
    }

    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    let out = await canvasToBlob(canvas, 'image/webp', IMG_QUALITY);
    if (!out) out = await canvasToBlob(canvas, 'image/jpeg', 0.88);
    if (!out) return null;

    return { blob: out, width, height };
  }

  /** 把处理好的 blob 落盘（Electron）或转 data URL（浏览器降级） */
  async function storeImage(blob, width, height) {
    const id = uid();
    const ext = extForMime(blob.type);

    if (native) {
      const name = newImageName(ext);
      const buffer = await blob.arrayBuffer();
      const res = await native.saveImage({ file: name, data: buffer });
      if (!res || res.ok !== true) throw new Error(res?.error || '图片保存失败');
      return { id, file: name, mime: blob.type, width, height, bytes: blob.size };
    }

    const data = await blobToDataUrl(blob);
    return { id, data, mime: blob.type || 'image/png', width, height, bytes: blob.size };
  }

  async function fileToImageRecord(file) {
    const type = (file.type || '').toLowerCase();

    if (type === 'image/svg+xml') throw new Error('暂不支持 SVG');
    if (type && !type.startsWith('image/')) throw new Error('不是图片文件');

    // GIF 保留原样，缩放会丢掉动画
    if (type === 'image/gif') {
      return storeImage(file, 0, 0);
    }

    const scaled = await downscaleImage(file);
    if (!scaled) throw new Error('图片无法解码');
    return storeImage(scaled.blob, scaled.width, scaled.height);
  }

  function renderImages(memo) {
    const images = memo ? memo.images || [] : [];

    if (!images.length) {
      el.imgstrip.hidden = true;
      el.imgstripList.replaceChildren();
      return;
    }

    el.imgstrip.hidden = false;
    const frag = document.createDocumentFragment();

    images.forEach((img, index) => {
      const thumb = document.createElement('div');
      thumb.className = 'img-thumb';
      thumb.dataset.index = String(index);
      thumb.setAttribute('role', 'button');
      thumb.tabIndex = 0;
      thumb.title = '点击查看大图';

      const pic = document.createElement('img');
      pic.alt = '图片 ' + (index + 1);
      pic.loading = 'lazy';
      pic.src = imgSrc(img);
      pic.addEventListener('error', () => {
        thumb.classList.add('img-thumb--broken');
        thumb.title = '这张图片的文件找不到了';
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'img-del';
      del.dataset.action = 'delete';
      del.title = '删除这张图片';
      del.innerHTML = CLOSE_ICON;

      thumb.append(pic, del);
      frag.appendChild(thumb);
    });

    if (images.length < MAX_IMAGES) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'img-add';
      add.dataset.action = 'add';
      add.title = '添加图片';
      add.innerHTML = PLUS_ICON;
      frag.appendChild(add);
    }

    el.imgstripList.replaceChildren(frag);
  }

  function resetImageArm() {
    clearTimeout(imageArmTimer);
    imageArmTimer = null;
    el.imgstripList.querySelectorAll('.img-del.is-arming').forEach((btn) => {
      btn.classList.remove('is-arming');
      btn.innerHTML = CLOSE_ICON;
    });
  }

  function removeImageAt(index) {
    const memo = getActive();
    if (!memo) return;
    const [removed] = memo.images.splice(index, 1);
    if (!removed) return;

    if (native && removed.file) {
      native.deleteImage(removed.file).catch(() => {});
    }

    resetImageArm();
    closeLightbox();
    memo.updatedAt = Date.now();
    renderImages(memo);
    updateMeta(memo);
    flushSave();
    toast('已删除图片');
  }

  async function addImages(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && (f.type || '').startsWith('image/'));
    if (!files.length) {
      toast('只能插入图片文件', 'error');
      return;
    }

    if (!getActive()) createMemo();

    const memo = getActive();
    if (!memo) return;
    memo.images = memo.images || [];

    const room = MAX_IMAGES - memo.images.length;
    if (room <= 0) {
      toast('每条备忘录最多 ' + MAX_IMAGES + ' 张图片', 'error');
      return;
    }

    let added = 0;
    for (const file of files.slice(0, room)) {
      if (file.size > MAX_IMAGE_BYTES) {
        toast('「' + (file.name || '图片') + '」超过 15MB，已跳过', 'error');
        continue;
      }
      try {
        const record = await fileToImageRecord(file);
        memo.images.push(record);
        added += 1;
      } catch (error) {
        toast(error?.message || '图片处理失败', 'error');
      }
    }

    if (files.length > room) {
      toast('每条最多 ' + MAX_IMAGES + ' 张，多余 ' + (files.length - room) + ' 张未加入', 'error');
    }
    if (!added) return;

    memo.updatedAt = Date.now();
    renderImages(memo);
    updateMeta(memo);
    const ok = flushSave();
    if (ok) toast('已加入 ' + added + ' 张图片');
  }

  function openLightbox(index) {
    const memo = getActive();
    const img = memo && memo.images ? memo.images[index] : null;
    if (!img) return;

    lightboxIndex = index;
    el.lightboxImg.src = imgSrc(img);
    const size = img.width && img.height ? img.width + '×' + img.height : '图片';
    const bytes = fmtBytes(img.bytes);
    el.lightboxInfo.textContent = bytes ? size + ' · ' + bytes : size;
    el.lightbox.hidden = false;
  }

  function closeLightbox() {
    lightboxIndex = -1;
    el.lightbox.hidden = true;
    el.lightboxImg.removeAttribute('src');
  }

  /* -------------------------------- 交互行为 -------------------------------- */

  function flushIfPending() {
    if (saveTimer) flushSave();
  }

  /* ------------------------------ 每日任务：交互 ------------------------------ */

  function setView(next) {
    const target = normalizeView(next);
    if (view === target) return;
    flushIfPending();
    view = target;
    state.view = target;
    persist();
    render();
  }

  function closeTaskAdd(clear) {
    el.taskAdd.hidden = true;
    el.taskAddTrigger.hidden = false;
    if (clear) {
      el.taskTitle.value = '';
      el.taskContent.value = '';
    }
  }

  function openTaskAdd() {
    if (view !== 'daily') setView('daily');
    el.taskAdd.hidden = false;
    el.taskAddTrigger.hidden = true;
    fitField(el.taskTitle);
    fitField(el.taskContent);
    el.taskTitle.focus();
    el.tasks.scrollTop = el.tasks.scrollHeight;
  }

  /**
   * 切到某一天。只改 activeDate 并确保当天容器存在，
   * 历史日期的任务与完成状态原样保留 —— 这就是「按天查看」。
   */
  function gotoDate(date) {
    if (!isDateKey(date)) return;
    if (date !== state.daily.activeDate) flushIfPending();

    state.daily.activeDate = date;
    ensureDay(date);
    // 输入到一半的内容留在表单里，切回来还能接着写
    closeTaskAdd(false);
    persist();

    if (view === 'daily') renderDaily();
    else render();
  }

  function shiftDay(delta) {
    const base = parseDateKey(state.daily.activeDate) || new Date();
    base.setDate(base.getDate() + delta);
    gotoDate(stampOf(base));
  }

  function taskRowOf(id) {
    const rows = el.tasks.children;
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].dataset.id === id) return rows[i];
    }
    return null;
  }

  function addTask(titleValue, contentValue) {
    const day = currentDay();
    const title = String(titleValue || '').trim().slice(0, MAX_TASK_TITLE);

    if (!title) {
      toast('任务标题不能为空', 'error');
      el.taskTitle.focus();
      return false;
    }

    if (day.tasks.length >= MAX_TASKS) {
      toast('一天最多 ' + MAX_TASKS + ' 条任务', 'error');
      return false;
    }

    // 重复添加：同一天内标题相同就拒绝，并把已有那条滚进视野
    if (DAILY_RULES.dedupeByTitle) {
      const dup = day.tasks.find((t) => t.title.toLowerCase() === title.toLowerCase());
      if (dup) {
        toast('今天已有同名任务');
        const row = taskRowOf(dup.id);
        if (row) {
          row.scrollIntoView({ block: 'nearest' });
          const field = row.querySelector('.task-title');
          if (field) {
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
          }
        }
        return false;
      }
    }

    const now = Date.now();
    day.tasks.push({
      id: uid(),
      title,
      content: String(contentValue || '').trim().slice(0, MAX_TASK_CONTENT),
      done: false,
      date: day.date,
      progress: null, // 新任务没有进度数据，按 0% 显示
      createdAt: now,
      updatedAt: now,
    });
    day.updatedAt = now;

    renderDaily();
    flushSave();
    el.tasks.scrollTop = el.tasks.scrollHeight;
    return true;
  }

  function toggleTask(id) {
    const day = currentDay();
    const task = day.tasks.find((t) => t.id === id);
    if (!task) return;

    task.done = !task.done;
    task.updatedAt = Date.now();
    day.updatedAt = task.updatedAt;

    // 只改这一行，不重绘整张列表：勾选时文字不闪、滚动位置不跳
    const row = taskRowOf(id);
    if (row) {
      row.dataset.state = task.done ? 'done' : 'todo';
      const toggle = row.querySelector('.item-toggle');
      if (toggle) {
        toggle.setAttribute('aria-checked', String(task.done));
        toggle.setAttribute(
          'aria-label',
          (task.done ? '标记为未完成：' : '标记为已完成：') + task.title
        );
      }
      paintTaskProgress(row, task);
    }

    paintDayProgress(day);
    flushSave();
  }

  function resetTaskArm() {
    clearTimeout(taskArmTimer);
    taskArmTimer = null;
    el.tasks.querySelectorAll('.item-del.is-arming').forEach((btn) => {
      btn.classList.remove('is-arming');
      btn.innerHTML = CLOSE_ICON;
    });
  }

  function deleteTask(id, btn) {
    const day = currentDay();
    const index = day.tasks.findIndex((t) => t.id === id);
    if (index < 0) return;

    // 与记录行一致：第一下进入待确认，第二下才真删
    if (!btn.classList.contains('is-arming')) {
      resetTaskArm();
      btn.classList.add('is-arming');
      btn.textContent = '确认';
      taskArmTimer = setTimeout(resetTaskArm, DELETE_ARM_MS);
      return;
    }

    resetTaskArm();
    day.tasks.splice(index, 1);
    day.updatedAt = Date.now();
    renderDaily();
    flushSave();
    toast('已删除一条任务');
  }

  function handleTaskInput(id, field, value) {
    const day = currentDay();
    const task = day.tasks.find((t) => t.id === id);
    if (!task) return;

    if (field === 'title') {
      // 允许中间态为空，但不写进数据：删空时任务不会凭空消失
      if (!String(value || '').trim()) return;
      task.title = value.slice(0, MAX_TASK_TITLE);
    } else {
      task.content = String(value || '').slice(0, MAX_TASK_CONTENT);
    }

    task.updatedAt = Date.now();
    day.updatedAt = task.updatedAt;

    if (field === 'title') {
      const row = taskRowOf(id);
      const toggle = row && row.querySelector('.item-toggle');
      if (toggle) {
        toggle.setAttribute(
          'aria-label',
          (task.done ? '标记为未完成：' : '标记为已完成：') + task.title
        );
      }
    }

    scheduleSave();
  }

  function handleTaskBlur(id, field, input) {
    const day = currentDay();
    const task = day.tasks.find((t) => t.id === id);
    if (!task) return;

    if (field === 'title' && !input.value.trim()) {
      // 空标题不落盘，失焦时恢复到上一个有效标题
      input.value = task.title;
      fitField(input);
      toast('任务标题不能为空');
    }
    flushIfPending();
  }

  /** 用户在任务行或新增表单里：跨天切换要让路，不能把输入框抽走 */
  function taskEditing() {
    const active = document.activeElement;
    return Boolean(active && active.closest && active.closest('.task, .task-add'));
  }

  /**
   * 自然日变化：昨天的任务原样留在历史里，今天回到空白（resetDoneOnNewDay 的语义）。
   * 只在前台、且用户没在输入时重绘，避免打断。
   */
  function checkDayRollover() {
    const today = todayStamp();
    if (today === lastSeenDay) return;
    lastSeenDay = today;

    if (!DAILY_RULES.openOnToday) return;

    state.daily.activeDate = today;
    ensureDay(today);

    if (view !== 'daily' || taskEditing()) return;

    renderDaily();
    persist();
    toast('新的一天，任务已重置');
  }

  function startDayWatcher() {
    clearInterval(dayTicker);
    dayTicker = setInterval(checkDayRollover, DAY_WATCH_MS);
  }

  function createMemo() {
    flushIfPending();
    // 从归档视图按 Ctrl+N 新建：先回到备忘录视图，否则卡片是隐藏的
    if (view !== 'memo') setView('memo');

    const now = Date.now();
    const memo = { id: uid(), title: '', items: [], images: [], createdAt: now, updatedAt: now };
    state.memos.unshift(memo);
    state.activeId = memo.id;

    render();
    const result = persist();
    if (result.ok) {
      setRecordState(memo.id, 'saved');
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
    } else {
      setRecordState(memo.id, result.reason === 'unavailable' ? 'temp' : 'error');
      setStatus(
        result.reason === 'unavailable' ? 'warn' : 'error',
        result.reason === 'unavailable' ? '临时模式 · 未写入本地' : '保存失败 · 点此重试'
      );
    }
    el.title.focus();
  }

  function switchTo(id) {
    if (!id || id === state.activeId) return;
    if (!state.memos.some((m) => m.id === id)) return;
    flushIfPending();
    state.activeId = id;
    persist();
    render();
  }

  function deleteActive() {
    const memo = getActive();
    if (!memo) return;

    if (!el.btnDelete.classList.contains('is-arming')) {
      el.btnDelete.classList.add('is-arming');
      el.btnDelete.textContent = '确认删除？';
      el.btnDelete.title = '再次点击确认删除（3 秒后取消）';
      clearTimeout(deleteArmTimer);
      deleteArmTimer = setTimeout(resetDeleteArm, DELETE_ARM_MS);
      return;
    }

    resetDeleteArm();
    clearTimeout(saveTimer);
    saveTimer = null;

    // 连带清理这条备忘录的图片文件，避免留下孤儿文件
    if (native && Array.isArray(memo.images)) {
      for (const img of memo.images) {
        if (img && img.file) native.deleteImage(img.file).catch(() => {});
      }
    }

    const index = state.memos.findIndex((m) => m.id === memo.id);
    state.memos.splice(index, 1);
    recordStates.delete(memo.id);
    state.activeId = state.memos.length ? state.memos[Math.min(index, state.memos.length - 1)].id : null;

    render();
    const result = persist();
    if (result.ok) {
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      setRecordState(state.activeId, 'saved');
      toast('已删除一条备忘录');
    } else {
      setStatus('error', '删除未能写入本地 · 点此重试');
      setRecordState(state.activeId, 'error');
    }
  }

  /* --------------------------------- 归档 --------------------------------- */

  /** 当前标题是否满足归档条件（集中在这里，改规则只动 ARCHIVE_RULES） */
  function canArchive(memo) {
    if (!memo) return false;
    const items = memo.items || [];
    if (ARCHIVE_RULES.requireAtLeastOne && !items.length) return false;
    if (ARCHIVE_RULES.requireAllDone && items.some((it) => it.done !== true)) return false;
    return true;
  }

  /** 只有全部处理完时才露出归档入口；顺手把条数写进提示 */
  function paintArchiveHint(memo) {
    const ok = canArchive(memo);
    el.archiveHint.hidden = !ok;
    if (ok) el.archiveHintText.textContent = memo.items.length + ' 条记录已全部处理';
  }

  function paintArchiveCount() {
    const n = state.archives.length;
    el.tabArchiveCount.hidden = !n;
    el.tabArchiveCount.textContent = String(n);
  }

  /**
   * 归档当前标题：把「标题 + 它的记录 + 图片」整块挪到归档区。
   * 其他标题、每日任务一律不碰；未处理的记录本来就不允许归档到这里。
   */
  function archiveActive() {
    const memo = getActive();
    if (!memo) return;

    if (!canArchive(memo)) {
      toast('这个标题下还有未处理的记录', 'error');
      return;
    }
    if (state.archives.length >= ARCHIVE_RULES.cap) {
      toast('归档区已达上限（' + ARCHIVE_RULES.cap + ' 个标题），请先清理', 'error');
      return;
    }

    flushIfPending();

    const index = state.memos.findIndex((m) => m.id === memo.id);
    if (index < 0) return;

    const archived = { ...memo, archivedAt: Date.now() };
    state.memos.splice(index, 1);
    state.archives.unshift(archived);
    state.archives.sort((a, b) => b.archivedAt - a.archivedAt);
    recordStates.delete(memo.id);

    // 归档后落到相邻的标题上；这是最后一个就回到空态
    state.activeId = state.memos.length
      ? state.memos[Math.min(index, state.memos.length - 1)].id
      : null;

    render();
    const result = persist();
    if (result.ok) {
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      setRecordState(state.activeId, 'saved');
      toast('已归档「' + displayTitle(memo) + '」· ' + memo.items.length + ' 条记录');
    } else {
      setStatus('error', '归档未能写入本地 · 点此重试');
      setRecordState(state.activeId, 'error');
    }
  }

  /** 把归档放回备忘录列表，内容和归档前完全一致 */
  function restoreArchive(id) {
    const index = state.archives.findIndex((a) => a.id === id);
    if (index < 0) return;

    flushIfPending();

    const arc = state.archives[index];
    state.archives.splice(index, 1);
    openArchives.delete(id);

    // 极端情况（通过备份导入又拿到同 id）换个 id，避免列表里出现两条同 id
    const memoId = state.memos.some((m) => m.id === arc.id) ? uid() : arc.id;
    const now = Date.now();
    const memo = {
      id: memoId,
      title: arc.title,
      items: arc.items,
      images: arc.images || [],
      createdAt: arc.createdAt,
      updatedAt: now,
    };

    state.memos.unshift(memo);
    state.activeId = memo.id;
    if (view === 'archive') {
      view = 'memo';
      state.view = 'memo';
    }

    render();
    const result = persist();
    if (result.ok) {
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      setRecordState(memo.id, 'saved');
      toast('已恢复「' + displayTitle(memo) + '」');
    } else {
      setStatus('error', '恢复未能写入本地 · 点此重试');
      setRecordState(memo.id, 'error');
    }
  }

  function resetArchiveArm() {
    clearTimeout(archiveArmTimer);
    archiveArmTimer = null;
    el.archiveList.querySelectorAll('.arc-del.is-arming').forEach((btn) => {
      btn.classList.remove('is-arming');
      btn.textContent = '删除';
      btn.title = '从归档中永久删除';
    });
  }

  /** 从归档里彻底删除（二次确认，和记录/标题的删除一致） */
  function deleteArchive(id, btn) {
    if (!btn.classList.contains('is-arming')) {
      resetArchiveArm();
      btn.classList.add('is-arming');
      btn.textContent = '确认删除';
      btn.title = '再次点击确认删除（3 秒后取消）';
      archiveArmTimer = setTimeout(resetArchiveArm, DELETE_ARM_MS);
      return;
    }

    resetArchiveArm();
    const index = state.archives.findIndex((a) => a.id === id);
    if (index < 0) return;

    const arc = state.archives[index];
    // 归档里的图片文件跟着清掉，避免留下孤儿文件
    if (native && Array.isArray(arc.images)) {
      for (const img of arc.images) {
        if (img && img.file) native.deleteImage(img.file).catch(() => {});
      }
    }

    state.archives.splice(index, 1);
    openArchives.delete(id);

    render();
    const result = persist();
    if (result.ok) {
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      toast('已从归档中删除');
    } else {
      setStatus('error', '删除未能写入本地 · 点此重试');
    }
  }

  const ARC_CHECK_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.6l4.3 4.3L19 7.2"/></svg>';
  const ARC_CARET_ICON =
    '<svg class="arc-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>';

  function buildArchiveRow(arc) {
    const open = openArchives.has(arc.id);

    const li = document.createElement('li');
    li.className = 'arc';
    li.dataset.id = arc.id;
    li.dataset.open = String(open);

    const head = document.createElement('div');
    head.className = 'arc-head';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'arc-toggle';
    toggle.dataset.action = 'open';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = open ? '收起记录' : '查看记录';
    toggle.innerHTML = ARC_CARET_ICON;

    const name = document.createElement('span');
    name.className = 'arc-name';
    name.textContent = displayTitle(arc);
    toggle.appendChild(name);

    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'arc-restore';
    restore.dataset.action = 'restore';
    restore.textContent = '恢复';
    restore.title = '放回备忘录列表';

    head.append(toggle, restore);

    const sub = document.createElement('div');
    sub.className = 'arc-sub';

    const meta = document.createElement('span');
    meta.className = 'arc-meta';
    const bits = [arc.items.length + ' 条记录', '归档于 ' + fmtDateTime(arc.archivedAt)];
    if (arc.images && arc.images.length) bits.push('含 ' + arc.images.length + ' 张图片');
    meta.textContent = bits.join(' · ');

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'arc-del';
    del.dataset.action = 'delete';
    del.textContent = '删除';
    del.title = '从归档中永久删除';

    sub.append(meta, del);
    li.append(head, sub);

    if (open) {
      const list = document.createElement('ul');
      list.className = 'arc-items';
      for (const item of arc.items) {
        const row = document.createElement('li');
        row.className = 'arc-item';
        row.innerHTML = ARC_CHECK_ICON;
        const text = document.createElement('span');
        text.textContent = item.text; // 用户内容只走 textContent
        row.appendChild(text);
        list.appendChild(row);
      }
      if (!arc.items.length) {
        const row = document.createElement('li');
        row.className = 'arc-item';
        row.textContent = '这个标题没有记录';
        list.appendChild(row);
      }
      li.appendChild(list);
    }

    return li;
  }

  function renderArchive() {
    const list = state.archives;

    el.archiveHeadCount.textContent = list.length + ' 个标题';
    el.archiveEmpty.hidden = list.length > 0;
    el.archiveList.hidden = !list.length;
    el.counter.textContent = list.length ? list.length + ' 个已归档标题' : '0 个归档';

    const frag = document.createDocumentFragment();
    for (const arc of list) frag.appendChild(buildArchiveRow(arc));
    el.archiveList.replaceChildren(frag);
  }

  /** 展开/收起一条归档的记录 */
  function toggleArchiveOpen(id) {
    const arc = state.archives.find((a) => a.id === id);
    if (!arc) return;

    if (openArchives.has(id)) openArchives.delete(id);
    else openArchives.add(id);

    // 只重绘这一条，列表滚动位置不动。
    // 不用 id 拼选择器：导入进来的 id 可能带引号/方括号，拼进去会直接抛 SyntaxError
    const rows = el.archiveList.children;
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].dataset.id !== id) continue;
      rows[i].replaceWith(buildArchiveRow(arc));
      break;
    }
  }

  function handleTitleInput() {
    const memo = getActive();
    if (!memo) return;

    // 标题是单行语义：粘贴进来的换行折成空格，避免 chip 里出现硬换行
    if (/[\r\n]/.test(el.title.value)) {
      const caret = el.title.selectionStart;
      const clean = el.title.value.replace(/[\r\n]+/g, ' ');
      el.title.value = clean.slice(0, MAX_TITLE);
      const pos = Math.min(clean.length, caret);
      el.title.setSelectionRange(pos, pos);
    }

    memo.title = el.title.value.slice(0, MAX_TITLE);
    memo.updatedAt = Date.now();

    updateMeta(memo);
    fitTitle();

    const label = displayTitle(memo);
    const activeChip = el.chips.querySelector('[aria-current="true"]');
    if (activeChip) {
      const chipLabel = activeChip.querySelector('.chip-label');
      if (chipLabel) chipLabel.textContent = label;
      activeChip.classList.toggle('chip--empty', !(memo.title || '').trim());
    }

    paintChipState(memo.id);
    setRecordState(memo.id, 'pending');
    scheduleSave();
  }

  /** 改某一条记录的文字 */
  function handleItemInput(id, value) {
    const memo = getActive();
    if (!memo) return;
    const item = memo.items.find((it) => it.id === id);
    if (!item) return;

    item.text = String(value || '').slice(0, MAX_ITEM);
    item.updatedAt = Date.now();
    memo.updatedAt = item.updatedAt;

    updateMeta(memo);
    paintChipState(memo.id);
    setRecordState(memo.id, 'pending');
    scheduleSave();

    if (value.length >= MAX_ITEM && Date.now() - limitToastAt > 2000) {
      limitToastAt = Date.now();
      toast('单条记录最多 ' + MAX_ITEM + ' 字');
    }
  }

  /** 记录被清空就整行移除，否则重开后会凭空消失 */
  function handleItemBlur(id) {
    const memo = getActive();
    if (!memo) return;
    const index = memo.items.findIndex((it) => it.id === id);
    if (index < 0) return;
    if (memo.items[index].text.trim()) return;

    memo.items.splice(index, 1);
    memo.updatedAt = Date.now();
    renderItems(memo);
    updateMeta(memo);
    updateProgress(memo);
    paintChipState(memo.id);
    flushSave();
  }

  /* ------------------------------- 导出 / 导入 ------------------------------- */

  /**
   * 每日任务的导出快照：只带有任务的日期，顺序稳定；
   * progress 没有就写 null，导入端不会把它变成 0。
   */
  function dailyForExport() {
    const days = state.daily.days
      .filter((day) => day.tasks.length > 0)
      .slice()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map((day) => ({
        date: day.date,
        tasks: day.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          content: t.content,
          done: t.done === true,
          date: t.date,
          progress: Number.isFinite(t.progress) ? t.progress : null,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        })),
        createdAt: day.createdAt,
        updatedAt: day.updatedAt,
      }));

    return { activeDate: state.daily.activeDate, days };
  }

  /**
   * 打包单个标题（备忘录或归档条目共用）：
   * 图片以 base64 内嵌，保证 JSON 单文件即可完整还原；同时保留 file 字段，
   * 方便同机直接复用已有文件。
   */
  async function packMemo(memo) {
    const images = [];
    for (const img of memo.images || []) {
      const item = {
        id: img.id,
        mime: img.mime,
        width: img.width,
        height: img.height,
        bytes: img.bytes,
      };

      let dataUrl = img.data || '';
      if (!dataUrl && native && img.file) {
        try {
          const res = await native.readImage(img.file);
          if (res && res.ok) dataUrl = res.dataUrl;
        } catch {
          /* 文件缺失就不带内容，导入时可跳过 */
        }
      }

      if (dataUrl) item.data = dataUrl;
      if (img.file) item.file = img.file;
      images.push(item);
    }

    return {
      id: memo.id,
      title: memo.title,
      items: (memo.items || []).map((it) => ({
        id: it.id,
        text: it.text,
        done: it.done === true,
        createdAt: it.createdAt,
        updatedAt: it.updatedAt,
      })),
      images,
      createdAt: memo.createdAt,
      updatedAt: memo.updatedAt,
    };
  }

  async function buildExportPayload() {
    const memos = [];
    for (const memo of state.memos) memos.push(await packMemo(memo));

    const archives = [];
    for (const arc of state.archives) {
      const packed = await packMemo(arc);
      packed.archivedAt = arc.archivedAt;
      archives.push(packed);
    }

    return JSON.stringify(
      {
        app: 'desktop-memo-card',
        version: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        memos,
        archives,
        daily: dailyForExport(),
      },
      null,
      2
    );
  }

  async function handleExport() {
    flushIfPending();

    const hasTasks = state.daily.days.some((day) => day.tasks.length > 0);
    if (!state.memos.length && !state.archives.length && !hasTasks) {
      toast('还没有可导出的内容');
      return;
    }

    let json;
    try {
      json = await buildExportPayload();
    } catch (error) {
      toast('打包备份失败：' + (error?.message || '未知错误'), 'error');
      return;
    }

    const suggestedName = '备忘录备份-' + todayStamp() + '.json';

    if (native) {
      try {
        const res = await native.exportData({ json, suggestedName });
        if (res && res.ok) {
          toast('已导出到 ' + (res.filePath || '文件'));
        } else if (!res || !res.canceled) {
          toast((res && res.error) || '导出失败', 'error');
        }
      } catch (error) {
        toast('导出失败：' + (error?.message || '未知错误'), 'error');
      }
      return;
    }

    // 浏览器降级：Blob 下载
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = suggestedName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('已导出到下载目录');
    } catch (error) {
      toast('导出失败：' + (error?.message || '未知错误'), 'error');
    }
  }

  /** 导入时把内嵌的 base64 图片还原成磁盘文件（Electron 下） */
  async function materializeImages(images) {
    const out = [];
    for (const img of images) {
      if (!img) continue;

      if (!img.data) {
        if (img.file) out.push(img);
        continue;
      }

      if (!native) {
        out.push(img);
        continue;
      }

      try {
        const bytes = dataUrlToBytes(img.data);
        const file = newImageName(extForMime(img.mime || 'image/png'));
        const res = await native.saveImage({ file, data: bytes.buffer });
        if (res && res.ok) {
          out.push({
            id: img.id,
            file,
            mime: img.mime,
            width: img.width,
            height: img.height,
            bytes: img.bytes || bytes.length,
          });
          continue;
        }
      } catch {
        /* 落盘失败就退回内联 data，至少不丢图 */
      }
      out.push(img);
    }
    return out;
  }

  /** 按日期合并导入的任务：同一天按任务 id 去重，已有数据一条不丢 */
  function mergeDaily(incoming) {
    let added = 0;

    for (const day of incoming.days) {
      if (!day.tasks.length) continue;

      let target = findDay(day.date);
      if (!target) {
        target = buildDay(day.date);
        target.createdAt = day.createdAt;
        state.daily.days.push(target);
      }

      const ids = new Set(target.tasks.map((t) => t.id));
      for (const task of day.tasks) {
        if (ids.has(task.id)) continue;
        if (target.tasks.length >= MAX_TASKS) break;
        target.tasks.push({ ...task, date: day.date });
        ids.add(task.id);
        added += 1;
      }
      target.updatedAt = Math.max(target.updatedAt, day.updatedAt);
    }

    state.daily.days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return added;
  }

  async function applyImport(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      toast('文件格式不正确，已保留原有数据', 'error');
      return false;
    }

    if (!parsed || typeof parsed !== 'object') {
      toast('不是有效的备份文件，已保留原有数据', 'error');
      return false;
    }

    const rawMemos = Array.isArray(parsed.memos) ? parsed.memos : [];
    const rawArchives = Array.isArray(parsed.archives) ? parsed.archives : [];
    const hasDailyField = parsed.daily && Array.isArray(parsed.daily.days);
    if (!rawMemos.length && !rawArchives.length && !hasDailyField) {
      toast('不是有效的备份文件，已保留原有数据', 'error');
      return false;
    }

    const incoming = [];
    for (const raw of rawMemos) {
      const memo = normalizeMemo(raw);
      if (!memo) continue;
      memo.images = await materializeImages(memo.images || []);
      incoming.push(memo);
    }

    const incomingArchives = [];
    for (const raw of rawArchives) {
      const arc = normalizeArchive(raw);
      if (!arc) continue;
      arc.images = await materializeImages(arc.images || []);
      incomingArchives.push(arc);
    }

    const incomingDaily = normalizeDaily(parsed.daily);
    const incomingTasks = incomingDaily.days.reduce((n, d) => n + d.tasks.length, 0);

    // 备忘录和归档共用一个 id 空间：同一条内容不能既在列表里又在归档里
    const existing = new Set(state.memos.map((m) => m.id));
    state.archives.forEach((a) => existing.add(a.id));

    const fresh = incoming.filter((m) => !existing.has(m.id));
    fresh.forEach((m) => existing.add(m.id));
    const freshArchives = incomingArchives.filter((a) => !existing.has(a.id));

    // 备忘录重复 + 归档重复 + 没有新任务 = 真的没东西可导
    if (!fresh.length && !freshArchives.length && !incomingTasks) {
      toast('这些内容已存在，无需重复导入', 'error');
      return false;
    }

    flushIfPending();

    if (fresh.length || freshArchives.length) {
      const archives = state.archives
        .concat(freshArchives.slice(0, Math.max(0, ARCHIVE_RULES.cap - state.archives.length)))
        .sort((a, b) => b.archivedAt - a.archivedAt);
      state = setStateFromMemos(
        state.memos.concat(fresh),
        fresh.length ? fresh[0].id : state.activeId,
        state.daily,
        state.view,
        archives
      );
    }
    const addedTasks = mergeDaily(incomingDaily);

    render();

    const result = persist();
    if (result.ok) {
      fresh.forEach((m) => setRecordState(m.id, 'saved'));
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
      const parts = [];
      if (fresh.length) parts.push(fresh.length + ' 条备忘录');
      if (freshArchives.length) parts.push(freshArchives.length + ' 条归档');
      if (addedTasks) parts.push(addedTasks + ' 条任务');
      toast('已导入 ' + parts.join('、'));
    } else {
      const kind = result.reason === 'unavailable' ? 'temp' : 'error';
      fresh.forEach((m) => setRecordState(m.id, kind));
      setStatus('error', '导入内容未能写入本地 · 点此重试');
      toast('导入内容未能写入本地存储', 'error');
    }
    return true;
  }

  async function handleImport() {
    if (native) {
      try {
        const res = await native.importData();
        if (!res || res.ok !== true) {
          if (res && !res.canceled) toast(res.error || '导入失败', 'error');
          return;
        }
        await applyImport(res.text);
      } catch (error) {
        toast('导入失败：' + (error?.message || '未知错误'), 'error');
      }
      return;
    }

    el.importFile.value = '';
    el.importFile.click();
  }

  /* -------------------------------- 事件绑定 -------------------------------- */

  function bindEvents() {
    /* ------------------------------ 视图切换 ------------------------------ */

    el.tabMemo.addEventListener('click', () => setView('memo'));
    el.tabDaily.addEventListener('click', () => setView('daily'));
    el.tabArchive.addEventListener('click', () => setView('archive'));

    // tablist 的键盘习惯：左右方向键在视图之间移动
    const viewTabs = [el.tabMemo, el.tabDaily, el.tabArchive];
    viewTabs.forEach((tab, i) => {
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const nextIndex = (i + step + viewTabs.length) % viewTabs.length;
        const nextTab = viewTabs[nextIndex];
        setView(nextTab.dataset.view);
        nextTab.focus();
      });
    });

    /* ------------------------------ 每日任务 ------------------------------ */

    el.dayPrev.addEventListener('click', () => shiftDay(-1));
    el.dayNext.addEventListener('click', () => shiftDay(1));
    el.dayLabel.addEventListener('click', () => gotoDate(todayStamp()));

    el.taskAddTrigger.addEventListener('click', openTaskAdd);
    el.taskCancel.addEventListener('click', () => closeTaskAdd(true));

    el.taskAdd.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!addTask(el.taskTitle.value, el.taskContent.value)) return;
      el.taskTitle.value = '';
      el.taskContent.value = '';
      fitField(el.taskTitle);
      fitField(el.taskContent);
      el.taskTitle.focus();
    });

    el.taskTitle.addEventListener('input', () => fitField(el.taskTitle));
    el.taskContent.addEventListener('input', () => fitField(el.taskContent));
    el.taskTitle.addEventListener('blur', flushIfPending);
    el.taskContent.addEventListener('blur', flushIfPending);

    // 标题回车跳到内容；内容框里的回车保持换行（多行备注）
    el.taskTitle.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey) return;
      if (event.isComposing) return;
      event.preventDefault();
      el.taskContent.focus();
    });

    el.tasks.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      const row = action.closest('.task');
      if (!row) return;
      const id = row.dataset.id;

      if (action.dataset.action === 'toggle') {
        toggleTask(id);
        return;
      }
      if (action.dataset.action === 'delete') {
        deleteTask(id, action);
      }
    });

    el.tasks.addEventListener('input', (event) => {
      const field = event.target.closest('.task-title, .task-content');
      if (!field) return;
      // 先按新内容重算高度，再写数据：折行后行高变化不会晚一帧
      fitField(field);
      const row = field.closest('.task');
      if (!row) return;
      handleTaskInput(
        row.dataset.id,
        field.classList.contains('task-title') ? 'title' : 'content',
        field.value
      );
    });

    el.tasks.addEventListener(
      'blur',
      (event) => {
        const field = event.target.closest('.task-title, .task-content');
        if (!field) return;
        const row = field.closest('.task');
        if (!row) return;
        handleTaskBlur(
          row.dataset.id,
          field.classList.contains('task-title') ? 'title' : 'content',
          field
        );
      },
      true
    );

    el.tasks.addEventListener('keydown', (event) => {
      const field = event.target.closest('.task-title');
      if (!field) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        if (event.isComposing) return;
        event.preventDefault();
        const row = field.closest('.task');
        const content = row && row.querySelector('.task-content');
        if (content) content.focus();
      } else if (event.key === 'Escape') {
        field.blur();
      }
    });

    el.chips.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (chip && chip.dataset.id) switchTo(chip.dataset.id);
    });

    /* -------------------------------- 归档 -------------------------------- */

    el.btnArchive.addEventListener('click', archiveActive);

    el.archiveList.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      const row = action.closest('.arc');
      if (!row) return;
      const id = row.dataset.id;

      if (action.dataset.action === 'open') {
        toggleArchiveOpen(id);
        return;
      }
      if (action.dataset.action === 'restore') {
        restoreArchive(id);
        return;
      }
      if (action.dataset.action === 'delete') {
        deleteArchive(id, action);
      }
    });

    el.btnNew.addEventListener('click', createMemo);
    el.btnEmptyNew.addEventListener('click', createMemo);

    el.title.addEventListener('input', () => {
      handleTitleInput();
      fitTitle();
    });

    el.title.addEventListener('blur', flushIfPending);

    el.title.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      if (event.isComposing) return;
      event.preventDefault();
      el.itemAddInput.focus();
    });

    /* ------------------------------ 记录列表事件 ------------------------------ */

    el.items.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      const row = action.closest('.item');
      if (!row) return;
      const id = row.dataset.id;

      if (action.dataset.action === 'toggle') {
        toggleItem(id);
        return;
      }
      if (action.dataset.action === 'delete') {
        deleteItem(id, action);
      }
    });

    el.items.addEventListener('input', (event) => {
      const input = event.target.closest('.item-text');
      if (!input) return;
      // 先按新内容重算高度，再写数据：折行后行高变化不会晚一帧
      fitField(input);
      const row = input.closest('.item');
      if (row) handleItemInput(row.dataset.id, input.value);
    });

    el.items.addEventListener('blur', (event) => {
      const input = event.target.closest('.item-text');
      if (!input) return;
      const row = input.closest('.item');
      if (row) handleItemBlur(row.dataset.id);
      flushIfPending();
    }, true);

    el.items.addEventListener('keydown', (event) => {
      const input = event.target.closest('.item-text');
      if (!input) return;
      // 回车提交这一条；Shift+回车换行；输入法选词的回车不拦
      if (event.key === 'Enter' && !event.shiftKey) {
        if (event.isComposing) return;
        event.preventDefault();
        input.blur();
        el.itemAddInput.focus();
      } else if (event.key === 'Escape') {
        input.blur();
      }
    });

    el.itemAdd.addEventListener('submit', (event) => {
      event.preventDefault();
      if (addItem(el.itemAddInput.value)) {
        el.itemAddInput.value = '';
        fitAdd();
      }
      el.itemAddInput.focus();
    });

    // 文本域不会像单行输入那样按回车提交表单：回车手动提交，Shift+回车换行
    el.itemAddInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey) return;
      if (event.isComposing) return;
      event.preventDefault();
      if (el.itemAdd.requestSubmit) el.itemAdd.requestSubmit();
      else el.itemAdd.dispatchEvent(new Event('submit', { cancelable: true }));
    });

    el.itemAddInput.addEventListener('input', fitAdd);
    el.itemAddInput.addEventListener('blur', flushIfPending);

    el.btnDelete.addEventListener('click', deleteActive);
    el.btnExport.addEventListener('click', async () => {
      dock.busy += 1;
      try {
        await handleExport();
      } finally {
        dock.busy -= 1;
        noteActivity();
        armCollapse(LEAVE_COLLAPSE);
      }
    });
    el.btnImport.addEventListener('click', async () => {
      dock.busy += 1;
      try {
        await handleImport();
      } finally {
        dock.busy -= 1;
        noteActivity();
        armCollapse(LEAVE_COLLAPSE);
      }
    });

    el.saveState.addEventListener('click', () => {
      if (el.saveState.dataset.state === 'error') flushSave({ announce: true });
    });

    // 卡片里这条记录自己的状态：只有失败时才能点，点了重试
    el.memoState.addEventListener('click', () => {
      if (recordStateOf(state.activeId).kind === 'error') flushSave({ announce: true });
    });

    el.importFile.addEventListener('change', async () => {
      const file = el.importFile.files && el.importFile.files[0];
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) {
        toast('文件过大（超过 20MB），无法导入', 'error');
        el.importFile.value = '';
        return;
      }
      try {
        const text = await file.text();
        await applyImport(text);
      } catch (error) {
        toast('读取文件失败：' + (error?.message || '未知错误'), 'error');
      }
      el.importFile.value = '';
    });

    /* ---------------------------- 图片：添加与查看 ---------------------------- */

    const pickImage = () => {
      if (!getActive()) createMemo();
      el.imageFile.value = '';
      holdDockForPicker();
      el.imageFile.click();
    };

    el.btnAddImage.addEventListener('click', pickImage);

    el.imageFile.addEventListener('change', async () => {
      const files = el.imageFile.files ? Array.from(el.imageFile.files) : [];
      el.imageFile.value = '';
      if (files.length) await addImages(files);
    });

    el.imgstripList.addEventListener('click', (event) => {
      const del = event.target.closest('[data-action="delete"]');
      if (del) {
        event.stopPropagation();
        if (del.classList.contains('is-arming')) {
          const thumb = del.closest('.img-thumb');
          removeImageAt(Number(thumb && thumb.dataset.index));
          return;
        }
        resetImageArm();
        del.classList.add('is-arming');
        del.textContent = '确认';
        clearTimeout(imageArmTimer);
        imageArmTimer = setTimeout(resetImageArm, DELETE_ARM_MS);
        return;
      }

      const add = event.target.closest('[data-action="add"]');
      if (add) {
        pickImage();
        return;
      }

      const thumb = event.target.closest('.img-thumb');
      if (thumb) openLightbox(Number(thumb.dataset.index));
    });

    el.imgstripList.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const thumb = event.target.closest('.img-thumb');
      if (!thumb) return;
      event.preventDefault();
      openLightbox(Number(thumb.dataset.index));
    });

    el.btnImgClose.addEventListener('click', closeLightbox);
    el.btnImgDelete.addEventListener('click', () => {
      if (lightboxIndex >= 0) removeImageAt(lightboxIndex);
    });
    el.lightbox.addEventListener('click', (event) => {
      if (event.target === el.lightbox) closeLightbox();
    });

    // 直接粘贴截图
    document.addEventListener('paste', (event) => {
      const clip = event.clipboardData;
      if (!clip) return;
      const items = clip.items;
      if (!items) return;

      // 剪贴板里有正常文字时按普通文本粘贴处理，不抢用户的文字
      const plain = clip.getData('text/plain');
      if (plain && plain.trim()) return;

      const files = [];
      for (const item of items) {
        if (item.kind === 'file' && (item.type || '').startsWith('image/')) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (!files.length) return;
      event.preventDefault();
      addImages(files);
    });

    // 拖文件进来
    const hasFiles = (event) => {
      const dt = event.dataTransfer;
      return Boolean(dt) && Array.from(dt.types || []).includes('Files');
    };

    el.app.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      el.dropzone.hidden = false;
    });

    el.app.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });

    el.app.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth -= 1;
      if (dragDepth <= 0) {
        dragDepth = 0;
        el.dropzone.hidden = true;
      }
    });

    el.app.addEventListener('drop', async (event) => {
      event.preventDefault();
      dragDepth = 0;
      el.dropzone.hidden = true;
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files) : [];
      const images = files.filter((f) => (f.type || '').startsWith('image/'));
      if (images.length) await addImages(images);
      else toast('只能拖入图片文件', 'error');
    });

    // 防止把文件拖到窗口别处时被浏览器直接打开
    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('drop', (event) => event.preventDefault());

    document.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;

      if (mod && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        // 每日视图里新建的是当天任务，不是新备忘录
        if (view === 'daily') openTaskAdd();
        else createMemo();
        return;
      }

      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        flushSave({ announce: true });
        return;
      }

      // 贴边 / 立即收起
      if (mod && event.shiftKey && event.key.toLowerCase() === 'h') {
        event.preventDefault();
        dockAction();
        return;
      }

      if (event.key === 'Escape') {
        if (!el.lightbox.hidden) {
          event.preventDefault();
          closeLightbox();
          return;
        }
        if (!el.taskAdd.hidden) {
          event.preventDefault();
          closeTaskAdd(true);
          return;
        }
        if (el.btnDelete.classList.contains('is-arming') || el.imgstripList.querySelector('.is-arming')) {
          event.preventDefault();
          resetDeleteArm();
          resetImageArm();
        }
        resetItemArm();
        resetTaskArm();
        resetArchiveArm();
        const focusedRow = document.activeElement && document.activeElement.closest
          ? document.activeElement.closest('.item-text')
          : null;
        if (focusedRow) focusedRow.blur();
        el.title.blur();
        el.itemAddInput.blur();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushIfPending();
      else checkDayRollover();
    });

    // 贴边收起再展开时可能已经跨天：定时器之外再补一次检查
    window.addEventListener('focus', checkDayRollover);

    window.addEventListener('beforeunload', () => {
      if (saveTimer) flushSave({ silent: true });
    });

    // 窗口宽度变了，折行位置就变了：重算所有文本域高度（一帧一次，避免拖动时抖动）
    let fitRaf = 0;
    window.addEventListener('resize', () => {
      if (fitRaf) cancelAnimationFrame(fitRaf);
      fitRaf = requestAnimationFrame(() => {
        fitRaf = 0;
        fitAllFields();
        // 宽度变了标题会重新折行，行数也可能变，得重新收敛高度
        snapChipbar();
      });
    });

    // 窗口控制（仅 Electron 有）
    if (native) {
      el.btnPin.addEventListener('click', async () => {
        const next = el.btnPin.getAttribute('aria-pressed') !== 'true';
        el.btnPin.setAttribute('aria-pressed', String(next));
        try {
          const actual = await native.setAlwaysOnTop(next);
          el.btnPin.setAttribute('aria-pressed', String(actual === true));
          toast(actual ? '已置顶' : '已取消置顶');
        } catch {
          el.btnPin.setAttribute('aria-pressed', String(!next));
          toast('置顶切换失败', 'error');
        }
      });

      el.btnMin.addEventListener('click', () => native.minimize());
      el.btnClose.addEventListener('click', () => native.close());
    } else {
      el.btnPin.hidden = true;
      el.btnMin.hidden = true;
      el.btnClose.hidden = true;
    }
  }

  /* ------------------------------ 贴边自动隐藏 ------------------------------ */
  /*
   * 分工：主进程负责「窗口在哪」（吸边、挪出屏幕），渲染层负责「内容怎么动」
   * 以及什么时候该收。收起的顺序必须是先滑出内容、再挪窗口，展开反过来，
   * 否则会看到卡片被窗口边缘硬切一刀。
   */

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function setDockClasses(side) {
    document.body.classList.toggle('is-dock-right', side === 'right');
    document.body.classList.toggle('is-dock-left', side === 'left');
    el.btnDock.setAttribute('aria-pressed', String(Boolean(side)));
    el.btnDock.title = side ? '已贴边 · 点击立即收起（Ctrl+Shift+H）' : '贴边自动隐藏（Ctrl+Shift+H）';
  }

  /** 主进程广播过来的贴边状态（吸边、鼠标停靠展开都会走这里） */
  function syncDock(next) {
    if (!next || typeof next !== 'object') return;

    const prevSide = dock.side;
    const prevCollapsed = dock.collapsed;

    dock.side = next.side === 'left' || next.side === 'right' ? next.side : null;
    dock.collapsed = next.collapsed === true;
    dock.minimized = next.minimized === true;
    setDockClasses(dock.side);

    if (prevCollapsed && !dock.collapsed) {
      // 主进程自己摊开的（悬停 / 全局热键 / 再次双击 exe）：
      // 把内容滑回来，并作废可能还在跑的收起流程
      dock.epoch += 1;
      dock.animating = false;
      disarmCollapse();
      document.body.classList.remove('is-collapsed', 'is-leaving');
      noteActivity();
    } else if (!prevCollapsed && dock.collapsed) {
      // 主进程自己收起的（极端情况，正常由渲染层先滑出）：至少别留半张卡
      document.body.classList.remove('is-leaving');
      document.body.classList.add('is-collapsed');
    }

    if (!dock.side) {
      document.body.classList.remove('is-collapsed', 'is-leaving');
      disarmCollapse();
    }

    if (!prevSide && dock.side && Date.now() - dock.bootedAt > 1500) {
      toast('已贴边 · 移开鼠标即收起');
    }
  }

  function disarmCollapse() {
    if (dock.timer) {
      clearTimeout(dock.timer);
      dock.timer = null;
    }
  }

  /** 指针回到面板 / 在面板里操作：取消待收起 */
  function noteActivity() {
    dock.pointerTick += 1;
    dock.lastActive = Date.now();
    disarmCollapse();
  }

  /** 在面板里打字：只记时间，不取消收起（否则一直敲键盘就永远收不起来） */
  function noteTyping() {
    dock.lastTyped = Date.now();
    dock.lastActive = Date.now();
  }

  function armCollapse(delay) {
    disarmCollapse();
    if (!native || !dock.side || dock.collapsed || dock.animating) return;
    dock.timer = setTimeout(collapseCheck, delay);
  }

  async function collapseCheck() {
    dock.timer = null;
    if (!native || !dock.side || dock.collapsed || dock.animating) return;

    // 系统对话框（导入导出 / 选图）开着：等它关掉再算，holdDockForPicker 释放时会重新起表
    if (dock.busy > 0) return;

    // 看图 / 删除二次确认：先不动，免得把用户正要做的事藏起来
    if (!el.lightbox.hidden || document.querySelector('.is-arming')) {
      armCollapse(1200);
      return;
    }

    // 指针到底在不在面板上：以主进程的光标位置为准，DOM 事件会漏
    const tick = dock.pointerTick;
    let inside = false;
    try {
      inside = await native.dock.cursorInside();
    } catch {
      inside = false;
    }
    // 问的这一刻指针又动了（可能是划回来）：当成还在面板里，绝不收
    if (inside || dock.pointerTick !== tick) return;

    // 指针在外、但刚还在敲字（手离开鼠标去用键盘）：等停手，别把写了一半的内容收走
    if (document.hasFocus() && Date.now() - dock.lastTyped < TYPING_GRACE) {
      armCollapse(TYPING_GRACE);
      return;
    }

    collapseCard('leave');
  }

  async function collapseCard(reason) {
    if (!native || !dock.side || dock.collapsed || dock.animating) return false;
    if (dock.busy > 0 || !el.lightbox.hidden) return false;
    // 窗口最小化时本来就不在桌面上，收起毫无意义；主进程也会拒绝
    if (dock.minimized) return false;

    dock.animating = true;
    const epoch = ++dock.epoch; // 这一轮收起的编号，被展开打断就作废
    disarmCollapse();

    // 先把焦点交出去：待保存的内容立即落盘，隐藏的窗口里也不留光标
    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function') active.blur();

    // 自动收起时留一条退路：滑出的这 260ms 里指针又划回来，就立刻退回原位
    const guard = reason === 'manual' ? -1 : dock.pointerTick;

    document.body.classList.add('is-leaving');
    await wait(SLIDE_MS);

    // 滑出途中被点开（或指针划回来）：撤销这次收起
    if (epoch !== dock.epoch) {
      document.body.classList.remove('is-leaving');
      dock.animating = false;
      return false;
    }
    if (guard !== -1 && dock.pointerTick !== guard) {
      document.body.classList.remove('is-leaving');
      dock.animating = false;
      armCollapse(LEAVE_COLLAPSE);
      return false;
    }

    let res = null;
    try {
      res = await native.dock.collapse(reason || 'idle');
    } catch {
      res = null;
    }

    // 主进程那边刚收完，用户就已经点了展开：立刻再摊开，别把人关在外面
    if (epoch !== dock.epoch) {
      document.body.classList.remove('is-leaving');
      dock.animating = false;
      await native.dock.expand('clicked-during-collapse').catch(() => {});
      document.body.classList.remove('is-collapsed');
      dock.collapsed = false;
      return false;
    }

    if (res && res.ok === false) {
      // 主进程拒绝了（系统对话框开着 / 窗口最小化）：把内容滑回来
      document.body.classList.remove('is-leaving');
      dock.animating = false;
      // 最小化时不要再起表，否则会每 2 秒「滑出→被拒→滑回」空转一轮
      if (res.reason === 'minimized') {
        dock.minimized = true;
        return false;
      }
      armCollapse(2000);
      return false;
    }

    dock.collapsed = true;
    document.body.classList.add('is-collapsed');
    document.body.classList.remove('is-leaving');
    dock.animating = false;
    return true;
  }

  /**
   * 展开：不管当前是什么状态都尽量把卡片弄回来。
   * 不再用 animating 当闸门 —— 收起动画进行到一半时用户点窄条，
   * 那次点击必须生效（旧实现会直接 return false，看起来就是「点了没反应」）。
   */
  async function expandCard(reason) {
    if (!native || !dock.side) return false;
    if (dock.waking) return false;

    dock.waking = true;
    dock.epoch += 1; // 作废正在进行的收起流程
    disarmCollapse();

    try {
      await native.dock.expand(reason || 'manual');
    } catch {
      // 主进程没回也不影响下面的收尾：窗口本身大概率已经回来了
    } finally {
      // 这个标志只是防连点重入，必须无条件放开，否则一次失败会永久锁死展开
      dock.waking = false;
    }

    dock.collapsed = false;
    dock.minimized = false;
    dock.animating = false;
    document.body.classList.remove('is-collapsed', 'is-leaving');
    noteActivity();
    // 不在这里起收起计时：热键唤回时指针多半在别处，一起表就会立刻又收回去。
    // 指针真的进过卡片再离开时，mouseout 会正常起表。
    return true;
  }

  /** 标题栏按钮：未贴边 → 吸边并收起；已贴边 → 立即收起 */
  async function dockAction() {
    if (!native) return;
    if (dock.collapsed) {
      await expandCard('tab');
      return;
    }

    if (!dock.side) {
      let res = null;
      try {
        res = await native.dock.snap(true);
      } catch {
        res = null;
      }
      if (res) syncDock(res);
      if (!dock.side) {
        toast('贴边失败，请稍后再试', 'error');
        return;
      }
      await wait(120);
    }

    await collapseCard('manual');
  }

  /**
   * 系统文件选择框打开期间按住自动收起：
   * 选择框会让窗口失焦，若不按住，用户还在挑文件时卡片就缩走了，
   * 选完回来的结果也看不见。等窗口重新获得焦点再放行。
   */
  function holdDockForPicker() {
    if (!native) return;
    dock.busy += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      dock.busy = Math.max(0, dock.busy - 1);
      window.removeEventListener('focus', release);
      noteActivity();
      // 选完文件指针多半还在对话框那一侧，给它一点时间回来
      armCollapse(LEAVE_COLLAPSE);
    };
    window.addEventListener('focus', release, { once: true });
    // 选择框是模态的：对话框关掉后鼠标才会再落到页面上
    window.addEventListener('mousemove', release, { once: true });
    window.addEventListener('pointerdown', release, { once: true });
    // 用户取消选择时有些平台不触发 focus，兜底 3 分钟
    setTimeout(release, 180000);
  }

  function bindDockEvents() {
    if (!native) {
      el.edgeTab.hidden = true;
      el.btnDock.hidden = true;
      return;
    }

    dock.bootedAt = Date.now();
    setDockClasses(null);

    // 收起后鼠标停在小标签上：主进程轮询到就展开，这里负责点击 / 键盘
    el.edgeTab.addEventListener('click', () => expandCard('tab'));
    el.edgeTab.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      expandCard('keyboard');
    });
    el.btnDock.addEventListener('click', dockAction);

    // 收起后整个 14px 可见条都是命中区：用户不一定非要压在 112px 的小标签上，
    // 点在标签上下空白处同样应该唤回（之前这些位置点了毫无反应）
    document.addEventListener(
      'pointerdown',
      () => {
        if (!dock.collapsed && !document.body.classList.contains('is-collapsed')) return;
        expandCard('strip');
      },
      true
    );

    // 指针在面板里：一直算「有活动」，待收起的表一律取消
    document.addEventListener('mousemove', noteActivity, { passive: true });
    document.addEventListener('pointerdown', noteActivity, true);

    // relatedTarget 为空 = 指针真的离开窗口了（在窗口内换元素不算）
    document.addEventListener('mouseout', (event) => {
      if (event.relatedTarget) return;
      armCollapse(LEAVE_COLLAPSE);
    });

    // 打字不算「指针在面板里」：只记录，收起前再按停手时间放行
    document.addEventListener('input', noteTyping, true);
    document.addEventListener('keydown', noteTyping, true);

    // 点到别的程序：指针基本已经离开，仍以光标位置为准
    window.addEventListener('blur', () => armCollapse(BLUR_COLLAPSE));
    window.addEventListener('focus', noteActivity);

    native.dock.onChange(syncDock);
    // 全局热键 / 再次双击 exe：主进程发明确的意图，不再用 toggle 猜状态
    native.dock.onCommand((command) => {
      if (command === 'expand') expandCard('command');
      else if (command === 'collapse') collapseCard('command');
      else if (command === 'toggle') dockAction();
    });

    native.dock
      .state()
      .then((res) => {
        syncDock(res);
        noteActivity();
      })
      .catch(() => {});
  }

  /* --------------------------------- 启动 --------------------------------- */

  function boot() {
    document.body.classList.toggle('is-electron', hasNative);

    state = loadState();
    view = normalizeView(state.view);

    // 打开就看到今天；历史日期仍能通过左右箭头翻回去
    if (DAILY_RULES.openOnToday) state.daily.activeDate = todayStamp();
    ensureDay(state.daily.activeDate);
    lastSeenDay = todayStamp();

    if (!storageOk) {
      showBanner('当前为临时模式，关闭后数据会丢失');
      // 存不了盘，每一条都不能声称「已保存」
      state.memos.forEach((m) => recordStates.set(m.id, { kind: 'temp', at: Date.now() }));
    }
    if (bootNotice) {
      showBanner(bootNotice);
      toast(bootNotice, 'error');
    }

    bindEvents();
    bindDockEvents();
    render();
    startDayWatcher();

    const hasTasks = state.daily.days.some((day) => day.tasks.length > 0);
    if (state.memos.length || state.archives.length || hasTasks) {
      setStatus('saved', '已保存 · ' + fmtClock(Date.now()));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
