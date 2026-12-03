'use strict';

/* ============================================================================
 * 贴边服务 —— 窗口吸附 / 收起 / 展开的几何与状态
 *
 * 设计要点：
 *  1. 窗口尺寸永远不变，只改变 x（收起时把窗口推到屏幕外，只留 peek 像素）。
 *  2. 收起的「视觉滑出」由渲染层的 CSS transition 完成，窗口位移是瞬时的：
 *     动画面在渲染层跑，不会被 setBounds 的逐帧抖动打断。
 *     顺序必须是「先把内容滑出去，再挪窗口」，展开时反之。
 *  3. 收起后由一个 110ms 的轮询判断鼠标是否停在小标签上（边缘 14px 很窄，
 *     依赖 DOM 的 mouseenter 在透明窗口上并不可靠）。
 * ========================================================================= */

const { screen } = require('electron');

const PEEK = 14; // 收起后仍留在屏幕内的像素宽度，也是展开热区宽度
const TAB_HEIGHT = 112; // 边缘标签的高度
const HOT_PADDING = 36; // 热区在标签上下各放宽的像素
const SNAP_DISTANCE = 44; // 距屏幕左右边缘多少像素内自动吸附
const POLL_INTERVAL = 110;
const HOVER_TICKS = 2; // 连续两次命中才展开，避免划过屏幕边缘就弹开

let getWindow = () => null;
let emit = () => {};
let side = null; // 'left' | 'right' | null
let collapsed = false;
let rest = null; // 展开态 bounds（真正要记住的位置）
let dialogDepth = 0;
let pollTimer = null;
let hoverTicks = 0;
let applyingUntil = 0;
let settleTimer = null;
let taskbarHidden = false;
let taskbarTimer = null;

/* --------------------------------- 基础工具 -------------------------------- */

function win() {
  const w = getWindow();
  return w && !w.isDestroyed() ? w : null;
}

function areaFor(bounds) {
  const display = screen.getDisplayMatching(bounds);
  return display.workArea;
}

function clampY(y, height, area) {
  const max = area.y + area.height - height;
  const min = area.y;
  if (max < min) return min;
  return Math.min(Math.max(y, min), max);
}

function applyBounds(bounds) {
  const w = win();
  if (!w) return;
  applyingUntil = Date.now() + 220;
  try {
    w.setBounds(bounds);
  } catch {
    // 显示器被拔掉之类的极端情况：保持原样，等下一次交互自愈
  }
}

/**
 * 收起态必须关掉可调整大小。
 *
 * 无边框窗口只要 resizable=true，Windows 就会给它一圈 WS_THICKFRAME 的
 * 命中边框（本机 112.5% 缩放下约 9px）。收起后露在屏幕上的只有 14px，
 * 这一圈边框几乎把它盖满 —— 真实鼠标点上去被系统当成「拖拽改宽度」，
 * 页面根本收不到 click，于是只剩主进程的光标轮询（悬停）能唤回。
 * 关掉之后整条 14px 都是页面可点区域。
 *
 * 调用时机要在窗口挪出屏幕之后（收起）/ 挪回屏幕之前（展开），
 * 避免切换窗口样式时在用户眼前闪一下。
 */
function setResizable(flag) {
  const w = win();
  if (!w) return;
  try {
    if (w.isResizable() !== flag) w.setResizable(flag);
  } catch {
    // 个别窗口管理器不支持，退化成只能靠悬停唤回，不影响其它功能
  }
}

function snapshotRest() {
  const w = win();
  if (w) rest = w.getBounds();
  return rest;
}

function flushX(area, target) {
  rest.x = target === 'left' ? area.x : area.x + area.width - rest.width;
}

function ensureRest() {
  if (!rest) snapshotRest();
  return rest;
}

/** 鼠标/窗口真正的可见矩形：收起时窗口大部分在屏幕外，只有一条窄边可见 */
function visibleRect(bounds) {
  if (!collapsed) return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  if (side === 'left') {
    return { x: bounds.x + bounds.width - PEEK, y: bounds.y, width: PEEK, height: bounds.height };
  }
  return { x: bounds.x, y: bounds.y, width: PEEK, height: bounds.height };
}

function pointInside(p, rect) {
  return (
    p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height
  );
}

/* ---------------------------------- 状态 ---------------------------------- */

function state() {
  return {
    side,
    collapsed,
    peek: PEEK,
    tabHeight: TAB_HEIGHT,
    snapDistance: SNAP_DISTANCE,
    taskbarHidden,
  };
}

function broadcast(extra) {
  const payload = { ...state(), ...(extra || {}) };
  try {
    emit(payload);
  } catch {
    // 广播失败不影响窗口本身
  }
  return payload;
}

/* --------------------------------- 吸附/贴合 -------------------------------- */

function nearestSide(bounds, area) {
  const gaps = edgeGaps(bounds, area);
  const nearest = Math.min(gaps.left, gaps.right);
  if (nearest > SNAP_DISTANCE) return null;
  return gaps.left <= gaps.right ? 'left' : 'right';
}

function edgeGaps(bounds, area) {
  return {
    left: bounds.x - area.x,
    right: area.x + area.width - (bounds.x + bounds.width),
  };
}

/** 手动贴边：吸附到最近的一条边；force 时无论多远都贴过去 */
function snap(force) {
  const w = win();
  if (!w) return state();

  if (collapsed) {
    // 收起状态下先摊开再吸附，避免在屏幕外算坐标
    collapsed = false;
    clearTaskbarTimer();
    syncTaskbar(false);
    stopPoll();
    setResizable(true);
  }

  snapshotRest();
  const area = areaFor(rest);
  const gaps = edgeGaps(rest, area);
  const target =
    force === true ? (gaps.left <= gaps.right ? 'left' : 'right') : nearestSide(rest, area);

  rest.y = clampY(rest.y, rest.height, area);
  side = target;
  if (target) flushX(area, target);

  applyBounds(rest);
  return broadcast({ reason: 'snap' });
}

/**
 * 用户拖动 / 改尺寸结束后再判断贴边。
 * move 与 resize 会混着来，且可能在系统把位置尺寸全部落定之前就发出
 * （读到的会是半新半旧的 bounds），所以两个事件合成一次「落定」再读。
 */
function handleMove() {
  scheduleSettle();
}

function handleResize() {
  scheduleSettle();
}

function scheduleSettle() {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(settle, 80);
}

function settle() {
  settleTimer = null;
  const w = win();
  if (!w || collapsed) return;
  if (Date.now() < applyingUntil) return; // 是自己在挪，不是用户拖的

  snapshotRest();
  const area = areaFor(rest);
  const target = nearestSide(rest, area);

  if (!target) {
    if (side !== null) {
      side = null;
      broadcast({ reason: 'undock' });
    }
    return;
  }

  const fromX = rest.x;
  const fromY = rest.y;
  rest.y = clampY(rest.y, rest.height, area);
  flushX(area, target);
  const wasSide = side;
  side = target;

  if (fromX !== rest.x || fromY !== rest.y) applyBounds(rest);
  broadcast({ reason: wasSide ? 'resize' : 'dock' });
}

/* --------------------------------- 收起/展开 -------------------------------- */

/**
 * 收起后把任务栏条目一起摘掉。
 * 窗口只是挪到屏幕外、并没有隐藏，若还留着任务栏按钮，任务栏里就会出现一个
 * 「点不到、也关不掉」的图标和占位，看不出程序到底是开着还是关了。
 * 展开时立刻恢复，用户仍能从任务栏把窗口叫回来。
 */
function syncTaskbar(hidden, force) {
  const w = win();
  if (!w) return;
  if (!force && taskbarHidden === hidden) return;
  taskbarHidden = hidden;
  try {
    w.setSkipTaskbar(hidden);
  } catch {
    // 个别 Linux 桌面环境不支持，忽略即可，不影响窗口本身的隐藏
  }
}

function clearTaskbarTimer() {
  if (taskbarTimer) clearTimeout(taskbarTimer);
  taskbarTimer = null;
}

function collapse(reason) {
  const w = win();
  if (!w) return { ...state(), ok: false, reason: 'no-window' };
  if (!side) return { ...state(), ok: false, reason: 'undocked' };
  if (collapsed) return { ...state(), ok: true, reason: 'already' };
  if (dialogDepth > 0) return { ...state(), ok: false, reason: 'dialog' };

  ensureRest();
  const area = areaFor(rest);
  const x = side === 'right' ? area.x + area.width - PEEK : area.x - rest.width + PEEK;

  collapsed = true;
  syncTaskbar(true);
  applyBounds({ x: Math.round(x), y: rest.y, width: rest.width, height: rest.height });
  setResizable(false);
  startPoll();

  // Windows 偶尔会把刚删掉的按钮补回来（窗口在同一批消息里还在移动），
  // 等位置落定后再确认一次；这期间若已经展开就不动它
  clearTaskbarTimer();
  taskbarTimer = setTimeout(() => {
    taskbarTimer = null;
    if (collapsed) syncTaskbar(true, true);
  }, 180);

  return broadcast({ ok: true, reason: reason || 'manual' });
}

function expand(reason) {
  const w = win();
  if (!w) return { ...state(), ok: false, reason: 'no-window' };
  if (!collapsed) {
    // 正常情况已经是可调整大小；兜一层，防止上次收起后没恢复
    setResizable(true);
    return { ...state(), ok: true, reason: 'already' };
  }

  ensureRest();
  // 摊开前再夹一次：换过显示器 / 分辨率变过也能落回可见区域
  const area = areaFor(rest);
  rest.y = clampY(rest.y, rest.height, area);
  if (side === 'left') rest.x = area.x;
  if (side === 'right') rest.x = area.x + area.width - rest.width;

  collapsed = false;
  clearTaskbarTimer();
  syncTaskbar(false);
  stopPoll();
  // 先恢复边框能力再挪回屏幕内，用户落地就能拖边改大小
  setResizable(true);
  applyBounds(rest);
  return broadcast({ ok: true, reason: reason || 'manual' });
}

/* ------------------------------ 收起态的边缘热区 ----------------------------- */

function startPoll() {
  if (pollTimer) return;
  hoverTicks = 0;
  pollTimer = setInterval(tick, POLL_INTERVAL);
}

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  hoverTicks = 0;
}

function tick() {
  const w = win();
  if (!w || !collapsed || !side) {
    stopPoll();
    return;
  }

  const rect = visibleRect(w.getBounds());
  const point = screen.getCursorScreenPoint();
  const centerY = rect.y + rect.height / 2;
  const half = TAB_HEIGHT / 2 + HOT_PADDING;
  const inStrip = pointInside(point, rect);
  const inTab = Math.abs(point.y - centerY) <= half;

  if (inStrip && inTab) {
    hoverTicks += 1;
    if (hoverTicks >= HOVER_TICKS) {
      hoverTicks = 0;
      expand('hover');
    }
    return;
  }
  hoverTicks = 0;
}

/* ---------------------------------- 对外接口 -------------------------------- */

function attach(options) {
  getWindow = (options && options.getWindow) || getWindow;
  emit = (options && options.onChange) || emit;
  const w = win();
  if (w) {
    snapshotRest();
    // 启动永远是摊开的，任务栏条目和拖拽改大小的能力都必须在
    syncTaskbar(false, true);
    setResizable(true);
  }
}

function restore(savedSide) {
  const w = win();
  if (!w) return state();

  snapshotRest();
  const area = areaFor(rest);
  rest.y = clampY(rest.y, rest.height, area);

  let target = null;
  if (savedSide === 'left' || savedSide === 'right') {
    const gap =
      savedSide === 'left' ? rest.x - area.x : area.x + area.width - (rest.x + rest.width);
    // 上次的贴边还成立（没换显示器、没被拖走）才恢复
    if (gap >= -8 && gap <= SNAP_DISTANCE + 24) target = savedSide;
  }

  side = target;
  if (target) flushX(area, target);
  setResizable(true);
  applyBounds(rest);
  syncTaskbar(false);
  return broadcast({ reason: 'restore' });
}

/**
 * 显示器变化（拔插、改分辨率、缩放、退出远程桌面）后把收起态的窗口
 * 重新贴回边缘；否则它可能停在旧屏幕的坐标上，既看不见也点不到。
 */
function reapply() {
  const w = win();
  if (!w || !collapsed || !side) return state();

  ensureRest();
  const area = areaFor(rest);
  rest.y = clampY(rest.y, rest.height, area);
  const x = side === 'right' ? area.x + area.width - PEEK : area.x - rest.width + PEEK;
  applyBounds({ x: Math.round(x), y: rest.y, width: rest.width, height: rest.height });
  return broadcast({ reason: 'display' });
}

function cursorInside() {
  const w = win();
  if (!w) return false;
  return pointInside(screen.getCursorScreenPoint(), visibleRect(w.getBounds()));
}

function persist() {
  const w = win();
  ensureRest();
  return {
    bounds: rest || (w ? w.getBounds() : null),
    dock: side,
    collapsed,
  };
}

function enterDialog() {
  dialogDepth += 1;
}

function leaveDialog() {
  dialogDepth = Math.max(0, dialogDepth - 1);
}

function dispose() {
  stopPoll();
  clearTaskbarTimer();
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  dialogDepth = 0;
}

module.exports = {
  PEEK,
  TAB_HEIGHT,
  SNAP_DISTANCE,
  attach,
  restore,
  snap,
  collapse,
  expand,
  handleMove,
  handleResize,
  cursorInside,
  reapply,
  persist,
  state,
  enterDialog,
  leaveDialog,
  dispose,
};
