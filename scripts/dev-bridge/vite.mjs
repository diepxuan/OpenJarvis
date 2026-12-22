// Plugin Vite + middleware cho Desktop Bridge — dùng bởi dev.sh.
//
// Gắn vào Vite đang chạy (`npm run dev`) qua config bọc ngoài
// (scripts/dev-bridge/vite.config.mjs); không sửa frontend/vite.config.ts.
//
// Plugin làm 2 việc:
//   1. Chèn thẻ <script src="/__desktop/shim.js"> vào <head>, trước module
//      chính, để `window.__TAURI_INTERNALS__` tồn tại trước import đầu tiên.
//      Thẻ này là script cổ điển (không phải module) nên chạy đồng bộ, còn
//      mọi module ES đều bị hoãn (deferred) theo chuẩn.
//   2. Mở POST /__desktop/invoke chuyển tiếp sang bridge.mjs (handleInvoke).

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleInvoke } from './bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SHIM_PATH = '/__desktop/shim.js';
export const INVOKE_PATH = '/__desktop/invoke';
const MAX_BODY_BYTES = 64 * 1024 * 1024; // audio transcription gửi mảng byte

let shimCache = null;

async function shimCode() {
  if (shimCache === null) {
    shimCache = await fs.readFile(path.join(HERE, 'shim.js'), 'utf8');
  }
  return shimCache;
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Middleware xử lý /__desktop/shim.js và /__desktop/invoke. */
export function desktopBridgeMiddleware() {
  return async function (req, res, next) {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === SHIM_PATH) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      const code = await shimCode();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : code);
      return;
    }

    if (url.pathname !== INVOKE_PATH) {
      next();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    // Chỉ chấp nhận JSON: chặn form/text POST chéo site (CSRF) và giữ body
    // đúng định dạng { cmd, args }.
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      sendJson(res, 415, { error: 'Content-Type must be application/json' });
      return;
    }
    // Trình duyệt gửi Sec-Fetch-Site; curl không gửi nên vẫn test được.
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
      sendJson(res, 403, { error: 'Cross-origin desktop bridge request refused' });
      return;
    }

    let body;
    try {
      body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
    } catch (err) {
      sendJson(res, 400, { error: `Invalid request: ${err instanceof Error ? err.message : err}` });
      return;
    }
    if (!body || typeof body !== 'object' || typeof body.cmd !== 'string' || !body.cmd) {
      sendJson(res, 400, { error: 'Missing "cmd"' });
      return;
    }
    const args = body.args && typeof body.args === 'object' ? body.args : {};
    try {
      const result = await handleInvoke(body.cmd, args);
      sendJson(res, 200, { result });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

/**
 * @returns {import('vite').Plugin}
 */
export function desktopBridge() {
  return {
    name: 'openjarvis-desktop-bridge',
    apply: 'serve',
    configureServer(server) {
      // Đăng ký ở hook thường (pre): middleware chạy trước middleware nội bộ
      // của Vite nên /__desktop/* không đi qua SPA fallback hay proxy.
      server.middlewares.use(desktopBridgeMiddleware());
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        return [
          {
            tag: 'script',
            attrs: { src: SHIM_PATH, 'data-openjarvis-desktop-bridge': '1' },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}

export default desktopBridge;
