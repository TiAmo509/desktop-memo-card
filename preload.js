'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 渲染层唯一可用的原生能力入口。
 * 注意：浏览器里没有这个对象，renderer.js 会据此降级为纯前端方案。
 */
contextBridge.exposeInMainWorld('memoAPI', {
  platform: process.platform,
  exportData: (payload) => ipcRenderer.invoke('memo:export', payload),
  importData: () => ipcRenderer.invoke('memo:import'),
  saveImage: (payload) => ipcRenderer.invoke('memo:image-save', payload),
  readImage: (file) => ipcRenderer.invoke('memo:image-read', file),
  deleteImage: (file) => ipcRenderer.invoke('memo:image-delete', file),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('win:always-on-top', flag === true),
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),

  /**
   * 贴边自动隐藏。收起的「滑出」动画在渲染层跑，主进程只负责把窗口
   * 挪到屏幕外 / 挪回来，所以调用顺序是渲染层控制的：
   *   收起：CSS 滑出 → collapse()；展开：expand() → CSS 滑入
   */
  dock: {
    state: () => ipcRenderer.invoke('edge:state'),
    snap: (force) => ipcRenderer.invoke('edge:snap', force === true),
    collapse: (reason) => ipcRenderer.invoke('edge:collapse', reason),
    expand: (reason) => ipcRenderer.invoke('edge:expand', reason),
    cursorInside: () => ipcRenderer.invoke('edge:cursor-inside'),
    onChange: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('edge:changed', listener);
      return () => ipcRenderer.removeListener('edge:changed', listener);
    },
    /** 全局热键 / 外部触发的收起-展开指令 */
    onCommand: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, command) => handler(command);
      ipcRenderer.on('dock:command', listener);
      return () => ipcRenderer.removeListener('dock:command', listener);
    },
  },
});
