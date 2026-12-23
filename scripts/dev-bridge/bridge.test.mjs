// Test cho Desktop Bridge (chạy: node --test scripts/dev-bridge/bridge.test.mjs).
// Không chạm /root/.openjarvis và không gọi API thật: mọi thứ dùng thư mục tạm
// + HTTP server giả trên cổng ngẫu nhiên.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { handleInvoke, inferenceFromFile, normalizeHost } from './bridge.mjs';

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'oj-bridge-'));
}

/** Server giả: ghi lại request và trả JSON theo bảng route. */
async function fakeApi() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      calls.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/health') {
        res.end(JSON.stringify({ status: 'ok' }));
      } else if (req.url === '/v1/models') {
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen3:0.6b' }] }));
      } else if (req.url === '/v1/cloud/reload') {
        res.end(JSON.stringify({ status: 'ok' }));
      } else if (req.url === '/v1/memory/search') {
        res.end(JSON.stringify({ results: [] }));
      } else {
        res.end(JSON.stringify({ echo: req.url }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('normalizeHost giống bản Rust', () => {
  assert.equal(normalizeHost('http://localhost:1234/v1'), 'http://localhost:1234');
  assert.equal(normalizeHost('http://localhost:1234/v1/'), 'http://localhost:1234');
  assert.equal(normalizeHost(' http://localhost:1234/ '), 'http://localhost:1234');
  assert.equal(normalizeHost('http://host:8000'), 'http://host:8000');
});

test('get_api_base trả origin trang (shim) / giá trị dự phòng (middleware)', async () => {
  const home = await tempHome();
  assert.equal(await handleInvoke('get_api_base', {}, { home }), 'http://127.0.0.1:8000');
  assert.equal(
    await handleInvoke('get_api_base', {}, { home, apiBase: 'https://example.test' }),
    'https://example.test',
  );
});

test('chưa có inference.json: mặc định Ollama, setup coi như đã xong', async () => {
  const home = await tempHome();
  const api = await fakeApi();
  try {
    assert.deepEqual(await handleInvoke('get_inference_source', {}, { home }), {
      kind: 'ollama',
      confirmed: true,
    });
    const status = await handleInvoke('get_setup_status', {}, { home, apiBase: api.base });
    assert.equal(status.phase, 'ready');
    assert.equal(status.requires_source, false);
    assert.equal(status.source, 'ollama');
  } finally {
    await api.close();
  }
});

test('get_setup_status: API chưa sống thì trả starting, không đòi chọn nguồn', async () => {
  const home = await tempHome();
  // Cổng đóng: lấy một cổng vừa mở rồi đóng ngay.
  const api = await fakeApi();
  const deadBase = api.base;
  await api.close();
  const status = await handleInvoke('get_setup_status', {}, { home, apiBase: deadBase });
  assert.equal(status.phase, 'starting');
  assert.equal(status.server_ready, false);
  assert.equal(status.requires_source, false);
});

test('set_inference_source: custom thiếu host/model bị từ chối', async () => {
  const home = await tempHome();
  await assert.rejects(
    () => handleInvoke('set_inference_source', { kind: 'custom', model: 'm' }, { home }),
    /A server URL is required/,
  );
  await assert.rejects(
    () => handleInvoke('set_inference_source', { kind: 'custom', host: 'http://x:1234' }, { home }),
    /A model name is required/,
  );
  await assert.rejects(
    () => handleInvoke('set_inference_source', { kind: 'vllm' }, { home }),
    /Unknown inference source kind/,
  );
  await assert.rejects(
    () =>
      handleInvoke(
        'set_inference_source',
        { kind: 'custom', host: 'ftp://x', model: 'm' },
        { home },
      ),
    /must start with http/,
  );
  await assert.rejects(
    () =>
      handleInvoke(
        'set_inference_source',
        { kind: 'custom', host: 'http://x:1234', model: 'm', engine: 'ollama' },
        { home },
      ),
    /Unknown OpenAI-compatible engine/,
  );
  await assert.rejects(
    () => fs.stat(path.join(home, 'inference.json')),
    /ENOENT/,
  );
});

test('set_inference_source custom: ghi đúng file, key theo engine', async () => {
  const home = await tempHome();
  await handleInvoke(
    'set_inference_source',
    {
      kind: 'custom',
      host: 'http://localhost:1234/v1/',
      model: 'qwen2.5-7b-instruct',
      engine: 'lmstudio',
      apiKey: 'sk-test',
    },
    { home },
  );
  const file = JSON.parse(await fs.readFile(path.join(home, 'inference.json'), 'utf8'));
  assert.deepEqual(file, {
    kind: 'custom',
    confirmed: true,
    model: 'qwen2.5-7b-instruct',
    host: 'http://localhost:1234',
    engine: 'lmstudio',
  });
  const keys = await fs.readFile(path.join(home, 'cloud-keys.env'), 'utf8');
  assert.match(keys, /^LMSTUDIO_API_KEY=sk-test$/m);
  // Host được đọc lại đúng như UI mong đợi.
  assert.equal((await handleInvoke('get_inference_source', {}, { home })).host, 'http://localhost:1234');
});

test('set_inference_source ollama: bỏ key custom, vẫn giữ model nếu có', async () => {
  const home = await tempHome();
  await handleInvoke(
    'set_inference_source',
    { kind: 'custom', host: 'http://localhost:1234', model: 'm', engine: 'vllm', apiKey: 'k' },
    { home },
  );
  await handleInvoke('set_inference_source', { kind: 'ollama' }, { home });
  const file = JSON.parse(await fs.readFile(path.join(home, 'inference.json'), 'utf8'));
  assert.deepEqual(file, { kind: 'ollama', confirmed: true });
  // Custom key vẫn còn trong store (desktop cũng không xoá key khi đổi nguồn).
  assert.match(await fs.readFile(path.join(home, 'cloud-keys.env'), 'utf8'), /VLLM_API_KEY=k/);

  await handleInvoke('set_inference_source', { kind: 'ollama', model: 'qwen3:0.6b' }, { home });
  const withModel = await handleInvoke('get_inference_source', {}, { home });
  assert.equal(withModel.model, 'qwen3:0.6b');
});

test('pending=true vẫn lưu confirmed=true (server không có bước managed-backend), restart áp dụng ngay', async () => {
  const home = await tempHome();
  await handleInvoke(
    'set_inference_source',
    {
      kind: 'custom',
      host: 'http://localhost:1234',
      model: 'm',
      engine: 'lmstudio',
      apiKey: 'pending-key',
      pending: true,
    },
    { home },
  );
  const file = JSON.parse(await fs.readFile(path.join(home, 'inference.json'), 'utf8'));
  assert.equal(file.confirmed, true);
  assert.match(await fs.readFile(path.join(home, 'cloud-keys.env'), 'utf8'), /LMSTUDIO_API_KEY=pending-key/);
  // Lựa chọn đã lưu được apply khi restart.
  const { serveArgsFromConfig } = await import('./test-helpers.mjs');
  assert.deepEqual(serveArgsFromConfig(inferenceFromFile(file)), [
    '--engine',
    'lmstudio',
    '--model',
    'm',
  ]);
});

test('reset_inference_source xoá file, quay lại mặc định', async () => {
  const home = await tempHome();
  await handleInvoke('set_inference_source', { kind: 'ollama' }, { home });
  await handleInvoke('reset_inference_source', {}, { home });
  await assert.rejects(() => fs.stat(path.join(home, 'inference.json')), /ENOENT/);
  assert.deepEqual(await handleInvoke('get_inference_source', {}, { home }), {
    kind: 'ollama',
    confirmed: true,
  });
});

test('cloud key: lưu, đọc status, xoá; reload gọi đúng API nội bộ', async () => {
  const home = await tempHome();
  const api = await fakeApi();
  try {
    await handleInvoke(
      'save_cloud_key',
      { keyName: 'OPENAI_API_KEY', keyValue: 'sk-1' },
      { home, apiBase: api.base },
    );
    let status = await handleInvoke('get_cloud_key_status', {}, { home });
    assert.equal(status.find((r) => r.key === 'OPENAI_API_KEY').set, true);
    assert.deepEqual(api.calls.map((c) => c.url), ['/v1/cloud/reload']);
    assert.deepEqual(JSON.parse(api.calls[0].body), { keys: { OPENAI_API_KEY: 'sk-1' } });

    await handleInvoke(
      'save_cloud_key',
      { keyName: 'OPENAI_API_KEY', keyValue: '' },
      { home, apiBase: api.base },
    );
    status = await handleInvoke('get_cloud_key_status', {}, { home });
    assert.equal(status.find((r) => r.key === 'OPENAI_API_KEY').set, false);
  } finally {
    await api.close();
  }
});

test('cloud key: từ chối tên không phải *_API_KEY, key có xuống dòng; cho phép dấu =', async () => {
  const home = await tempHome();
  await assert.rejects(
    () => handleInvoke('save_cloud_key', { keyName: 'OPENAI_API_KEY\nX=1', keyValue: 'k' }, { home }),
    /Invalid API key name/,
  );
  await assert.rejects(
    () => handleInvoke('save_cloud_key', { keyName: 'BAD', keyValue: 'k' }, { home }),
    /Invalid API key name/,
  );
  await assert.rejects(
    () => handleInvoke('save_cloud_key', { keyName: 'OPENAI_API_KEY', keyValue: 'a\nb' }, { home }),
    /must not contain line breaks/,
  );
  // Dấu '=' hợp lệ (khớp hành vi desktop): cloud-keys.env đọc bằng split('=', 1).
  await handleInvoke('save_cloud_key', { keyName: 'OPENAI_API_KEY', keyValue: 'abc=def' }, { home });
  const status = await handleInvoke('get_cloud_key_status', {}, { home });
  assert.equal(status.find((r) => r.key === 'OPENAI_API_KEY').set, true);
});

test('cloud key: khi custom thêm <ENGINE>_API_KEY vào danh sách status', async () => {
  const home = await tempHome();
  await handleInvoke(
    'set_inference_source',
    { kind: 'custom', host: 'http://localhost:1234', model: 'm', engine: 'vllm' },
    { home },
  );
  const status = await handleInvoke('get_cloud_key_status', {}, { home });
  assert.equal(status.some((r) => r.key === 'VLLM_API_KEY'), true);
});

test('lệnh đọc API gọi đúng path nội bộ, bỏ qua apiUrl client gửi', async () => {
  const home = await tempHome();
  const api = await fakeApi();
  try {
    const args = { apiUrl: 'http://evil.example:9', apiKey: 'leak' };
    const health = await handleInvoke('check_health', args, { home, apiBase: api.base });
    assert.deepEqual(health, { status: 'ok' });
    const models = await handleInvoke('fetch_models', args, { home, apiBase: api.base });
    assert.equal(models.data[0].id, 'qwen3:0.6b');
    const search = await handleInvoke(
      'search_memory',
      { ...args, query: 'xin chào', topK: 3 },
      { home, apiBase: api.base },
    );
    assert.deepEqual(search, { results: [] });
    assert.deepEqual(
      api.calls.map((c) => c.url),
      ['/health', '/v1/models', '/v1/memory/search'],
    );
    for (const call of api.calls) {
      assert.equal(call.headers.authorization, undefined);
    }
    assert.deepEqual(JSON.parse(api.calls[2].body), { query: 'xin chào', top_k: 3 });
  } finally {
    await api.close();
  }
});

test('lệnh shell/plugin và lệnh lạ bị từ chối, không có lệnh nào mở shell', async () => {
  const home = await tempHome();
  for (const cmd of ['run_jarvis_command', 'plugin:updater|check', 'plugin:shell|execute', 'whatever']) {
    await assert.rejects(() => handleInvoke(cmd, {}, { home }), /not available/);
  }
});

test('start_backend/stop_backend không chạm tiến trình; overlay trả rỗng', async () => {
  const home = await tempHome();
  assert.equal(await handleInvoke('start_backend', {}, { home }), null);
  assert.equal(await handleInvoke('stop_backend', {}, { home }), null);
  assert.equal(await handleInvoke('get_overlay_conversation', {}, { home }), '[]');
});

test('submit_savings chỉ nhận https://*.supabase.co', async () => {
  const home = await tempHome();
  assert.equal(
    await handleInvoke('submit_savings', { supabaseUrl: '', supabaseKey: '' }, { home }),
    false,
  );
  await assert.rejects(
    () =>
      handleInvoke(
        'submit_savings',
        { supabaseUrl: 'http://evil.example', supabaseKey: 'k', payload: {} },
        { home },
      ),
    /must be an https/,
  );
  await assert.rejects(
    () =>
      handleInvoke(
        'submit_savings',
        { supabaseUrl: 'https://evil.example', supabaseKey: 'k', payload: {} },
        { home },
      ),
    /must be an https/,
  );
});
