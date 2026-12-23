// Test cho Desktop Bridge (chạy: node --test scripts/dev-bridge/bridge.test.mjs).
// Không chạm /root/.openjarvis và không gọi API thật: mọi thứ dùng thư mục tạm
// + HTTP server giả trên cổng ngẫu nhiên.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { handleInvoke, inferenceFromFile, normalizeHost } from './bridge.mjs';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const INFERENCE_PY = path.join(HERE, 'inference.py');
// apply-host cần tomlkit: ưu tiên python của .venv (giống run-backend.sh).
const VENV_PYTHON = path.resolve(HERE, '..', '..', '.venv', 'bin', 'python');
const PYTHON = process.env.OPENJARVIS_TEST_PYTHON || VENV_PYTHON;

async function runInferencePy(args, env, home) {
  try {
    const { stdout, stderr } = await execFileAsync(PYTHON, [INFERENCE_PY, ...args], {
      env: { ...process.env, OPENJARVIS_HOME: home, ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'oj-bridge-'));
}

/** Server giả: ghi lại request và trả JSON theo bảng route. */
async function fakeApi(options = {}) {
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
      res.setHeader('Content-Type', 'application/json');
      if (options.requireAuth && req.headers.authorization !== `Bearer ${options.requireAuth}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ detail: 'Missing Authorization header' }));
        return;
      }
      res.statusCode = 200;
      if (req.url === '/health') {
        const healthStatus = options.healthStatus ?? 200;
        res.statusCode = healthStatus;
        res.end(JSON.stringify(healthStatus === 200 ? { status: 'ok' } : { detail: 'Engine unhealthy' }));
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
  // Scheme viết hoa là URL hợp lệ; hạ lowercase để inference.py không từ chối.
  assert.equal(normalizeHost('HTTP://localhost:1234/v1'), 'http://localhost:1234');
  assert.equal(normalizeHost('HTTPS://Example.com'), 'https://Example.com');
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
      { home, apiBase: api.base, allowReload: true },
    );
    let status = await handleInvoke('get_cloud_key_status', {}, { home });
    assert.equal(status.find((r) => r.key === 'OPENAI_API_KEY').set, true);
    assert.deepEqual(api.calls.map((c) => c.url), ['/v1/cloud/reload']);
    assert.deepEqual(JSON.parse(api.calls[0].body), { keys: { OPENAI_API_KEY: 'sk-1' } });

    await handleInvoke(
      'save_cloud_key',
      { keyName: 'OPENAI_API_KEY', keyValue: '' },
      { home, apiBase: api.base, allowReload: true },
    );
    status = await handleInvoke('get_cloud_key_status', {}, { home });
    assert.equal(status.find((r) => r.key === 'OPENAI_API_KEY').set, false);
  } finally {
    await api.close();
  }
});

test('cloud key: không gửi key tới tiến trình loopback không sở hữu (không có server.json)', async () => {
  const home = await tempHome();
  const api = await fakeApi();
  try {
    await handleInvoke(
      'save_cloud_key',
      { keyName: 'OPENAI_API_KEY', keyValue: 'sk-secret' },
      { home, apiBase: api.base },
    );
    // Không có server.json -> không xác minh được chủ sở hữu -> không reload,
    // key không bị POST đi đâu cả nhưng vẫn lưu file cho lần khởi động sau.
    assert.deepEqual(api.calls, []);
    assert.match(await fs.readFile(path.join(home, 'cloud-keys.env'), 'utf8'), /OPENAI_API_KEY=sk-secret/);
  } finally {
    await api.close();
  }
});

test('API loopback có OPENJARVIS_API_KEY: bridge gửi Bearer, 401 thành lỗi', async () => {
  const home = await tempHome();
  const api = await fakeApi({ requireAuth: 'server-key' });
  try {
    process.env.OPENJARVIS_API_KEY = 'server-key';
    const models = await handleInvoke('fetch_models', {}, { home, apiBase: api.base });
    assert.equal(models.data[0].id, 'qwen3:0.6b');
    assert.equal(api.calls[0].headers.authorization, 'Bearer server-key');
    // Client không được tự chèn apiKey khác vào header.
    await handleInvoke('fetch_models', { apiKey: 'client-key' }, { home, apiBase: api.base });
    assert.equal(api.calls[1].headers.authorization, 'Bearer server-key');

    process.env.OPENJARVIS_API_KEY = 'wrong-key';
    await assert.rejects(
      () => handleInvoke('fetch_models', {}, { home, apiBase: api.base }),
      /HTTP 401/,
    );
  } finally {
    delete process.env.OPENJARVIS_API_KEY;
    await api.close();
  }
});

test('get_setup_status: /health 503 -> phase error (engine unhealthy), không phải starting', async () => {
  const home = await tempHome();
  const api = await fakeApi({ healthStatus: 503 });
  try {
    const status = await handleInvoke('get_setup_status', {}, { home, apiBase: api.base });
    assert.equal(status.phase, 'error');
    assert.equal(status.server_ready, false);
    assert.match(status.error, /unhealthy/i);
  } finally {
    await api.close();
  }
});

test('reset_inference_source mở lại chooser (requires_source) cho tới khi chọn lần nữa', async () => {
  const home = await tempHome();
  const api = await fakeApi();
  try {
    await handleInvoke('set_inference_source', { kind: 'ollama' }, { home });
    assert.equal(
      (await handleInvoke('get_setup_status', {}, { home, apiBase: api.base })).requires_source,
      false,
    );
    await handleInvoke('reset_inference_source', {}, { home });
    const afterReset = await handleInvoke('get_setup_status', {}, { home, apiBase: api.base });
    assert.equal(afterReset.phase, 'awaiting_source');
    assert.equal(afterReset.requires_source, true);
    assert.equal(afterReset.source, 'unconfigured');

    await handleInvoke('set_inference_source', { kind: 'ollama' }, { home });
    assert.equal(
      (await handleInvoke('get_setup_status', {}, { home, apiBase: api.base })).requires_source,
      false,
    );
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

test('files lỗi quyền (không phải ENOENT) -> ném lỗi thay vì coi như chưa cấu hình', async () => {
  const home = await tempHome();
  // Tạo inference.json dạng thư mục -> readFile ném EISDIR (không phải ENOENT).
  await fs.mkdir(path.join(home, 'inference.json'));
  await assert.rejects(
    () => handleInvoke('get_inference_source', {}, { home }),
    /Cannot read inference\.json/,
  );
  const home2 = await tempHome();
  await fs.mkdir(path.join(home2, 'cloud-keys.env'));
  await assert.rejects(
    () => handleInvoke('get_cloud_key_status', {}, { home: home2 }),
    /Cannot read cloud-keys\.env/,
  );
});

test('transcribe_audio gửi Bearer từ OPENJARVIS_API_KEY; apiKey client chỉ là dự phòng', async () => {
  const home = await tempHome();
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      calls.push({
        url: req.url,
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.headers.authorization !== 'Bearer server-key') {
        res.statusCode = 401;
        res.end(JSON.stringify({ detail: 'Missing Authorization header' }));
        return;
      }
      res.end(JSON.stringify({ text: 'xin chào' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    process.env.OPENJARVIS_API_KEY = 'server-key';
    const result = await handleInvoke(
      'transcribe_audio',
      { audioData: [1, 2, 3], filename: 'a.webm', apiKey: 'ignored-key' },
      { home, apiBase: base },
    );
    assert.deepEqual(result, { text: 'xin chào' });
    assert.equal(calls[0].url, '/v1/speech/transcribe');
    assert.equal(calls[0].authorization, 'Bearer server-key');
    assert.match(calls[0].contentType, /^multipart\/form-data; boundary=/);

    // Không có key trong env -> dùng apiKey client (Rust cũng nhận apiKey).
    delete process.env.OPENJARVIS_API_KEY;
    const viaClient = await handleInvoke(
      'transcribe_audio',
      { audioData: [1, 2, 3], filename: 'a.webm', apiKey: 'server-key' },
      { home, apiBase: base },
    );
    assert.deepEqual(viaClient, { text: 'xin chào' });
    // Không có cả hai -> 401 thành lỗi.
    await assert.rejects(
      () =>
        handleInvoke(
          'transcribe_audio',
          { audioData: [1, 2, 3], filename: 'a.webm' },
          { home, apiBase: base },
        ),
      /Transcription failed \(401\)/,
    );
  } finally {
    delete process.env.OPENJARVIS_API_KEY;
    await new Promise((resolve) => server.close(resolve));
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

test('inference.py env: ollama/custom/pending/không có file', async () => {
  const home = await tempHome();
  let r = await runInferencePy(['env'], {}, home);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');

  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'ollama', confirmed: true, model: 'qwen3:1.7b' }),
  );
  r = await runInferencePy(['env'], {}, home);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /OPENJARVIS_SERVE_ARGS='--engine ollama --model qwen3:1.7b'/);
  assert.match(r.stdout, /OPENJARVIS_MODEL=qwen3:1.7b/);

  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'custom', confirmed: true, host: 'http://localhost:1234', model: 'm', engine: 'vllm' }),
  );
  r = await runInferencePy(['env'], {}, home);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /OPENJARVIS_SERVE_ARGS='--engine vllm --model m'/);
  assert.equal(r.stdout.includes('OPENJARVIS_MODEL='), false);

  // confirmed=false (bản chờ) không được áp dụng.
  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'ollama', confirmed: false, model: 'nope' }),
  );
  r = await runInferencePy(['env'], {}, home);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
});

test('inference.py env-keys: chỉ xuất key hợp lệ, không có file -> rỗng', async () => {
  const home = await tempHome();
  let r = await runInferencePy(['env-keys'], {}, home);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  await fs.writeFile(
    path.join(home, 'cloud-keys.env'),
    '# c\nOPENAI_API_KEY="sk-a=b"\nTAVILY_API_KEY=tvly-1\nbad name=x\nLOWER_API_KEY=y\nEMPTY_API_KEY=\n',
  );
  r = await runInferencePy(['env-keys'], {}, home);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /export OPENAI_API_KEY=sk-a=b/);
  assert.match(r.stdout, /export TAVILY_API_KEY=tvly-1/);
  assert.match(r.stdout, /export LOWER_API_KEY=y/);
  assert.equal(r.stdout.includes('EMPTY_API_KEY'), false);
  assert.equal(r.stdout.includes('bad name'), false);
});

test('inference.py apply-host: ghi host đúng, giữ phần khác, chặn config lạ', async () => {
  const home = await tempHome();
  const config = path.join(home, 'config.toml');
  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'custom', confirmed: true, host: 'http://localhost:1234', model: 'm', engine: 'vllm' }),
  );
  await fs.writeFile(config, '# keep\n[server]\nport = 8000\n\n[engine.ollama]\nhost = "http://gpu:11434"\n');
  let r = await runInferencePy(['apply-host'], {}, home);
  assert.equal(r.code, 0, r.stderr);
  let text = await fs.readFile(config, 'utf8');
  assert.match(text, /# keep/);
  assert.match(text, /port = 8000/);
  assert.match(text, /host = "http:\/\/gpu:11434"/);
  assert.match(text, /\[engine\.vllm\]\nhost = "http:\/\/localhost:1234"/);

  // Host uppercase vẫn được chấp nhận (bridge hạ scheme trước khi ghi file).
  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'custom', confirmed: true, host: 'http://new:9', model: 'm', engine: 'lmstudio' }),
  );
  r = await runInferencePy(['apply-host'], {}, home);
  assert.equal(r.code, 0, r.stderr);
  assert.match(await fs.readFile(config, 'utf8'), /host = "http:\/\/new:9"/);

  // engine = "ollama" (sai shape) -> dừng rõ ràng, không traceback.
  await fs.writeFile(config, 'engine = "ollama"\n');
  r = await runInferencePy(['apply-host'], {}, home);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /không phải table/);
  assert.equal(r.stderr.includes('Traceback'), false);

  // engine là inline table -> cũng dừng rõ ràng, không traceback.
  await fs.writeFile(config, 'engine = { default = "ollama" }\n');
  r = await runInferencePy(['apply-host'], {}, home);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /không phải table/);
  assert.equal(r.stderr.includes('Traceback'), false);

  // UTF-8 hỏng: inference.py cảnh báo, không traceback, các lệnh vẫn chạy.
  await fs.writeFile(path.join(home, 'inference.json'), Buffer.from([0xff, 0xfe]));
  r = await runInferencePy(['env'], {}, home);
  assert.equal(r.code, 0);
  assert.match(r.stderr, /không đọc được/);
  assert.equal(r.stderr.includes('Traceback'), false);
  r = await runInferencePy(['env-keys'], {}, home);
  assert.equal(r.code, 0);
  assert.equal(r.stderr.includes('Traceback'), false);
});

test('run-backend.sh dùng đúng python và nạp cloud key (không chạy jarvis thật)', async () => {
  const home = await tempHome();
  await fs.writeFile(path.join(home, 'cloud-keys.env'), 'OPENAI_API_KEY=sk-from-file\n');
  await fs.writeFile(
    path.join(home, 'inference.json'),
    JSON.stringify({ kind: 'custom', confirmed: true, host: 'http://localhost:1234', model: 'm', engine: 'vllm' }),
  );
  const script = path.resolve(HERE, 'run-backend.sh');
  // Không chạy script thật (nó exec uv run jarvis); chỉ kiểm tra nó tồn tại,
  // dùng python của .venv và có bước nạp env-keys.
  const text = await fs.readFile(script, 'utf8');
  assert.match(text, /\.venv\/bin\/python/);
  assert.match(text, /env-keys/);
  assert.match(text, /load_exports/);
  const { execFile: exec } = await import('node:child_process');
  const help = await new Promise((resolve) => {
    exec('bash', ['-n', script], (err) => resolve(err ? (err.message ?? 'err') : 'ok'));
  });
  assert.equal(help, 'ok');
  assert.ok(home);
});
