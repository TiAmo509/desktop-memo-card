'use strict';

/**
 * 图片存储服务：文件落在 userData/images/，渲染层通过 memo-img:// 协议读取。
 * 抽成独立模块，主进程与验收脚本可以共用同一份真实逻辑。
 */

const { app, ipcMain, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const SCHEME = 'memo-img';
const IMAGE_NAME_RE = /^[a-z0-9][a-z0-9_-]{5,60}\.(png|jpg|jpeg|webp|gif|avif)$/i;
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

let imagesDir = '';

function ensureImagesDir() {
  if (!imagesDir) imagesDir = path.join(app.getPath('userData'), 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  return imagesDir;
}

/** 把文件名解析成绝对路径，越界或非法名字返回 null */
function imagePathOf(file) {
  if (typeof file !== 'string' || !IMAGE_NAME_RE.test(file)) return null;
  const dir = path.resolve(ensureImagesDir());
  const full = path.resolve(dir, file);
  if (path.dirname(full) !== dir) return null;
  return full;
}

function mimeOf(file) {
  return MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function toBuffer(data) {
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return Buffer.from(data, 'base64');
  return null;
}

/** 必须在 app ready 之前调用 */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** app ready 之后调用 */
function registerProtocol() {
  protocol.handle(SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      const file = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const full = imagePathOf(file);
      if (!full) return new Response('not found', { status: 404 });

      const data = await fs.promises.readFile(full);
      return new Response(data, {
        headers: { 'content-type': mimeOf(file), 'cache-control': 'no-cache' },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
}

function registerIpc() {
  ipcMain.handle('memo:image-save', async (_event, payload) => {
    try {
      const file = String(payload?.file || '');
      const full = imagePathOf(file);
      if (!full) return { ok: false, error: '文件名不合法' };

      const buffer = toBuffer(payload?.data);
      if (!buffer || !buffer.length) return { ok: false, error: '图片内容为空' };
      if (buffer.length > 12 * 1024 * 1024) return { ok: false, error: '单张图片超过 12MB' };

      await fs.promises.writeFile(full, buffer);
      return { ok: true, file };
    } catch (error) {
      return { ok: false, error: error?.message || '保存图片失败' };
    }
  });

  ipcMain.handle('memo:image-read', async (_event, file) => {
    try {
      const full = imagePathOf(file);
      if (!full) return { ok: false, error: '文件名不合法' };
      const buffer = await fs.promises.readFile(full);
      return { ok: true, dataUrl: `data:${mimeOf(file)};base64,${buffer.toString('base64')}` };
    } catch (error) {
      return { ok: false, error: error?.message || '读取图片失败' };
    }
  });

  ipcMain.handle('memo:image-delete', async (_event, file) => {
    try {
      const full = imagePathOf(file);
      if (!full) return { ok: false, error: '文件名不合法' };
      await fs.promises.unlink(full);
      return { ok: true };
    } catch (error) {
      // 文件本来就不在，视作删除成功
      if (error?.code === 'ENOENT') return { ok: true };
      return { ok: false, error: error?.message || '删除图片失败' };
    }
  });
}

module.exports = {
  SCHEME,
  ensureImagesDir,
  imagePathOf,
  mimeOf,
  registerScheme,
  registerProtocol,
  registerIpc,
};
