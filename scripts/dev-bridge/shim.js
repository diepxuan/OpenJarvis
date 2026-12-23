// Desktop Bridge shim — chèn trước module chính của WebUI khi chạy qua dev.sh.
//
// Cung cấp `window.__TAURI_INTERNALS__` tối thiểu để frontend coi WebUI là app
// desktop Tauri (isTauri() === true), rồi chuyển `invoke(cmd, args)` về
// middleware /__desktop/invoke của Vite. Không có quyền gì ngoài các lệnh mà
// scripts/dev-bridge/bridge.mjs cho phép.
(function () {
  if (typeof window === 'undefined' || window.__TAURI_INTERNALS__) return;

  var INVOKE_PATH = '/__desktop/invoke';
  var callbacks = {};
  var nextCallbackId = 1;

  function transformCallback(callback, once) {
    var id = nextCallbackId++;
    callbacks[id] = { callback: callback, once: !!once };
    return id;
  }

  function runCallback(id, data, error) {
    var entry = callbacks[id];
    if (!entry) return;
    if (entry.once) delete callbacks[id];
    try {
      entry.callback(data, error);
    } catch (e) {
      console.error('[desktop-bridge] callback error', e);
    }
  }

  function unregisterCallback(id) {
    delete callbacks[id];
  }

  async function invoke(cmd, args, options) {
    args = args || {};
    // Bắt buộc trả origin của trang: nếu trả 127.0.0.1:8000 thì trình duyệt
    // từ xa sẽ gọi chính máy người dùng thay vì server.
    if (cmd === 'get_api_base') return window.location.origin;

    var res;
    try {
      res = await fetch(INVOKE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: cmd, args: args }),
        signal: options && options.signal,
      });
    } catch (e) {
      throw new Error('Desktop bridge unreachable: ' + (e && e.message ? e.message : e));
    }

    var text = await res.text();
    var parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch (e) {
      parsed = null;
    }
    if (!res.ok) {
      throw new Error(parsed && parsed.error ? parsed.error : text || 'HTTP ' + res.status);
    }
    return parsed ? parsed.result : null;
  }

  window.__TAURI_INTERNALS__ = {
    invoke: invoke,
    transformCallback: transformCallback,
    unregisterCallback: unregisterCallback,
    runCallback: runCallback,
    callbacks: callbacks,
    convertFileSrc: function (filePath) {
      return 'asset://localhost/' + encodeURIComponent(filePath);
    },
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' },
    },
    plugins: {
      path: { sep: '/', delimiter: ':' },
    },
  };
})();
