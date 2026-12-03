'use strict';

const { app, BrowserWindow, ipcMain, dialog, screen, globalShortcut, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const imageService = require('./image-service');
const edgeService = require('./edge-service');

// 自定义图片协议必须在 app ready 之前注册
imageService.registerScheme();

// 开发时 app 名是 package.json 的 name，打包后可能变成 productName（中文），
// userData 目录会跟着变 —— 固定成同一个目录，换 exe 之后原来的备忘录还在。
try {
  const dataDir = path.join(app.getPath('appData'), 'desktop-memo-card');
  if (app.getPath('userData') !== dataDir) app.setPath('userData', dataDir);
} catch {
  // 拿不到 appData 就用 Electron 的默认目录，不阻塞启动
}

const DEFAULT_STATE = {
  width: 380,
  // 记录模型多了一条新增行 + 进度行，默认高度给足 560
  height: 560,
  x: null,
  y: null,
  alwaysOnTop: false,
  // 上次贴的是哪条边；收起状态不持久化，每次启动都摊开展示
  dock: null,
};

const MIN_WIDTH = 320;
const MIN_HEIGHT = 400;

/** @type {BrowserWindow | null} */
let mainWindow = null;
let stateFile = '';
let saveTimer = null;

/* ---------------------------------- 窗口状态 ---------------------------------- */

function resolveStateFile() {
  try {
    stateFile = path.join(app.getPath('userData'), 'window-state.json');
  } catch {
    stateFile = '';
  }
}

function loadWindowState() {
  try {
    const raw = fs.readFileSync(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STATE };
    const dock = parsed.dock === 'left' || parsed.dock === 'right' ? parsed.dock : null;
    return {
      width: Number.isFinite(parsed.width) ? Math.max(MIN_WIDTH, parsed.width) : DEFAULT_STATE.width,
      height: Number.isFinite(parsed.height) ? Math.max(MIN_HEIGHT, parsed.height) : DEFAULT_STATE.height,
      x: Number.isFinite(parsed.x) ? parsed.x : null,
      y: Number.isFinite(parsed.y) ? parsed.y : null,
      alwaysOnTop: parsed.alwaysOnTop === true,
      dock,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function isVisibleOnSomeDisplay(bounds) {
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      bounds.x < area.x + area.width &&
      bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height &&
      bounds.y + bounds.height > area.y
    );
  });
}

function flushWindowState() {
  if (!mainWindow || mainWindow.isDestroyed() || !stateFile) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    // 收起时窗口大部分在屏幕外，必须记住「摊开」时的位置，否则下次启动会落在屏幕外
    const persisted = edgeService.persist();
    const bounds = (persisted && persisted.bounds) || mainWindow.getBounds();
    const payload = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      alwaysOnTop: mainWindow.isAlwaysOnTop(),
      dock: (persisted && persisted.dock) || null,
    };
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // 状态记不下来不影响主流程，静默忽略
  }
}

function scheduleWindowStateSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushWindowState, 400);
}

/* ----------------------------------- 窗口 ----------------------------------- */

function createWindow() {
  const state = loadWindowState();

  /** @type {import('electron').BrowserWindowConstructorOptions} */
  const options = {
    width: state.width,
    height: state.height,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    roundedCorners: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: '桌面备忘录',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // 窗口最小化/被遮挡时也让渲染层定时器正常跑，避免自动保存被节流
      backgroundThrottling: false,
    },
  };

  if (Number.isFinite(state.x) && Number.isFinite(state.y)) {
    const candidate = { x: state.x, y: state.y, width: state.width, height: state.height };
    if (isVisibleOnSomeDisplay(candidate)) {
      options.x = state.x;
      options.y = state.y;
    }
  }

  mainWindow = new BrowserWindow(options);

  if (state.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
    // 恢复上次的贴边（只贴边、不收起：启动永远是摊开可用的）
    edgeService.attach({
      getWindow: () => mainWindow,
      onChange: (next) => {
        scheduleWindowStateSave();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('edge:changed', next);
        }
      },
    });
    edgeService.restore(state.dock);
  });

  mainWindow.on('resize', () => {
    edgeService.handleResize();
    scheduleWindowStateSave();
  });
  mainWindow.on('moved', () => {
    edgeService.handleMove();
    scheduleWindowStateSave();
  });
  // Linux 下不一定有 moved，用防抖的 move 兜底
  mainWindow.on('move', scheduleWindowStateSave);
  mainWindow.on('close', flushWindowState);
  mainWindow.on('closed', () => {
    edgeService.dispose();
    mainWindow = null;
  });
}

/* ----------------------------------- IPC ----------------------------------- */

function safeName(name) {
  const fallback = '备忘录备份.json';
  if (typeof name !== 'string' || !name.trim()) return fallback;
  // 只保留文件名安全字符，避免路径穿越
  const cleaned = name.replace(/[\\/:*?"<>|\r\n]/g, '').trim();
  return cleaned || fallback;
}

ipcMain.handle('memo:export', async (_event, payload) => {
  edgeService.enterDialog();
  try {
    const json = typeof payload?.json === 'string' ? payload.json : '';
    if (!json) return { ok: false, error: '没有可导出的内容' };

    const suggested = safeName(payload?.suggestedName);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出备忘录备份',
      defaultPath: path.join(app.getPath('documents'), suggested),
      filters: [{ name: 'JSON 备份', extensions: ['json'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    await fs.promises.writeFile(result.filePath, json, 'utf8');
    return { ok: true, filePath: result.filePath };
  } catch (error) {
    return { ok: false, error: error?.message || '写入文件失败' };
  } finally {
    // 系统对话框打开期间禁止自动收起，否则窗口会消失在对话框背后
    edgeService.leaveDialog();
  }
});

ipcMain.handle('memo:import', async () => {
  edgeService.enterDialog();
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入备忘录备份',
      defaultPath: app.getPath('documents'),
      filters: [{ name: 'JSON 备份', extensions: ['json'] }],
      properties: ['openFile'],
    });

    if (result.canceled || !result.filePaths?.length) {
      return { ok: false, canceled: true };
    }

    const filePath = result.filePaths[0];
    const stat = await fs.promises.stat(filePath);
    if (stat.size > 20 * 1024 * 1024) {
      return { ok: false, error: '文件过大（超过 20MB），无法导入' };
    }

    const text = await fs.promises.readFile(filePath, 'utf8');
    return { ok: true, text, filePath };
  } catch (error) {
    return { ok: false, error: error?.message || '读取文件失败' };
  } finally {
    edgeService.leaveDialog();
  }
});

ipcMain.handle('win:always-on-top', (_event, flag) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const next = flag === true;
  mainWindow.setAlwaysOnTop(next, 'floating');
  scheduleWindowStateSave();
  return mainWindow.isAlwaysOnTop();
});

ipcMain.on('win:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.on('win:close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

/* --------------------------------- 贴边 IPC --------------------------------- */

ipcMain.handle('edge:state', () => edgeService.state());
ipcMain.handle('edge:snap', (_event, force) => edgeService.snap(force === true));
ipcMain.handle('edge:collapse', (_event, reason) => edgeService.collapse(reason));
ipcMain.handle('edge:expand', (_event, reason) => edgeService.expand(reason));
ipcMain.handle('edge:cursor-inside', () => edgeService.cursorInside());

/**
 * 收起后任务栏里不再有入口，所以留一个全局热键把人叫回来。
 * 收起/展开的滑行动画在渲染层，这里只转发意图，由它决定先后顺序；
 * 万一渲染层没响应（被节流、卡在动画里），主进程兜底把窗口挪回来。
 */
function toggleDockFromShortcut() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const s = edgeService.state();

  if (s.collapsed) {
    wakeUp('shortcut');
    return;
  }

  // 还没贴边：先吸到最近的边，再让渲染层滑出
  if (!s.side) {
    edgeService.snap(true);
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('dock:command', 'collapse');
    }, 140);
    return;
  }

  mainWindow.webContents.send('dock:command', 'collapse');
}

/**
 * 把收起的卡片叫回来。三条线同时走，谁先到算谁：
 *   1. 渲染层收指令 → 先挪窗口再滑入内容（有动画）
 *   2. 主进程直接 expand → 广播后渲染层 syncDock 会跟着去掉 is-collapsed
 *   3. 再补一次 show/focus，确保窗口回到前台
 * 只靠 (1) 的话，渲染层要是还没加载完或卡住，用户按热键就毫无反应。
 */
function wakeUp(reason) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const contents = mainWindow.webContents;
  if (!contents.isDestroyed()) contents.send('dock:command', 'expand');

  // 200ms 后还没摊开就由主进程硬来：宁可少一段滑入动画，也不能叫不出来
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!edgeService.state().collapsed) return;
    edgeService.expand(reason || 'wake');
    mainWindow.show();
    mainWindow.focus();
  }, 200);

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** 再次双击 exe / 从任务栏唤回：收起态要连内容一起摊开，不能只 show() */
function focusExistingWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (edgeService.state().collapsed) wakeUp('second-instance');
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* ---------------------------------- 生命周期 ---------------------------------- */

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    focusExistingWindow();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.local.desktop-memo-card');
    resolveStateFile();
    imageService.ensureImagesDir();
    imageService.registerProtocol();
    imageService.registerIpc();

    createWindow();

    // 全局唤回：Ctrl+Shift+H
    try {
      globalShortcut.register('CommandOrControl+Shift+H', toggleDockFromShortcut);
    } catch {
      // 组合键被别的程序占用时静默失败，边缘窄条仍然是入口
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else focusExistingWindow();
    });

    // 拔插显示器 / 改分辨率 / 缩放变化：收起态的窗口要重新贴回可见边缘，
    // 否则它会停在旧坐标上，用户看不到也点不到（只剩热键能救）
    screen.on('display-metrics-changed', () => edgeService.reapply());
    screen.on('display-added', () => edgeService.reapply());
    screen.on('display-removed', () => edgeService.reapply());

    // 睡眠唤醒后窗口可能被系统挪到了别处，收起态重新贴一次边
    try {
      powerMonitor.on('resume', () => edgeService.reapply());
    } catch {
      // 个别平台不支持，忽略
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('before-quit', flushWindowState);
}
