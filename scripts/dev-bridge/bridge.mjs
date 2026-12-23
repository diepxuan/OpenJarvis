// Xử lý các lệnh Tauri mà WebUI gọi khi `window.__TAURI_INTERNALS__` được bật.
//
// Chạy phía server (Vite dev middleware) nên chỉ nói chuyện với API loopback
// 127.0.0.1:8000 và các file trạng thái trong OPENJARVIS_HOME. Không bao giờ
// dùng `apiUrl` do client gửi lên (chống biến nó thành cửa SSRF).
//
// Mỗi lệnh được ánh xạ sang hành vi gần nhất với app desktop Tauri
// (frontend/src-tauri/src/lib.rs), vì UI chỉ kiểm tra isTauri() rồi gọi các
// lệnh này thay cho nhánh web.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_API_BASE = 'http://127.0.0.1:8000';
const ALLOWED_ENGINES = new Set(['lmstudio', 'vllm', 'sglang', 'llamacpp', 'mlx']);
const DEFAULT_CUSTOM_ENGINE = 'lmstudio';

// Giống MANAGED_CLOUD_KEY_NAMES trong lib.rs.
const MANAGED_CLOUD_KEYS = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY',
  'ATLASCLOUD_API_KEY',
  'MINIMAX_API_KEY',
  'TAVILY_API_KEY',
];

const INVALID_KEY_NAME = /^[A-Z0-9_]+_API_KEY$/;

/** Cùng quy tắc với openjarvis.core.paths.get_config_dir(). */
export function configDir() {
  const home = process.env.OPENJARVIS_HOME;
  if (home) return path.resolve(home.replace(/^~(?=$|\/)/, os.homedir()));
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) return path.join(path.resolve(xdg), 'openjarvis');
  return path.join(os.homedir(), '.openjarvis');
}

function inferencePath(dir) {
  return path.join(dir, 'inference.json');
}

function cloudKeysPath(dir) {
  return path.join(dir, 'cloud-keys.env');
}

/** Thư mục vừa bấm "Change inference source" (trong RAM, xoá khi chọn lại). */
const sourceResetDirs = new Set();

/** Giống openjarvis.core.config.load_config(): OPENJARVIS_CONFIG thắng. */
function configPath(dir) {
  const override = process.env.OPENJARVIS_CONFIG;
  if (override) {
    return path.resolve(override.replace(/^~(?=$|\/)/, os.homedir()));
  }
  return path.join(dir, 'config.toml');
}

/** OPENJARVIS_API_KEY của server loopback (env hoặc config.toml). */
async function serverApiKey(dir) {
  const fromEnv = process.env.OPENJARVIS_API_KEY;
  if (fromEnv) return fromEnv;
  // serve.py: nếu env không có thì đọc [server.auth] api_key trong
  // get_config_dir()/config.toml. Thử cả đường OPENJARVIS_CONFIG (nếu có).
  for (const candidate of new Set([configPath(dir), path.join(dir, 'config.toml')])) {
    try {
      const text = await fs.readFile(candidate, 'utf8');
      const section = text.match(/\[server\.auth\][^\[]*/);
      if (!section) continue;
      const m = section[0].match(/^\s*api_key\s*=\s*(?:"([^"]*)"|'([^']*)')/m);
      if (m) return m[1] ?? m[2] ?? '';
    } catch {
      // thử file kế tiếp
    }
  }
  return '';
}

/**
 * Gửi kèm Bearer khi API loopback có bật OPENJARVIS_API_KEY.
 * `clientKey` (args.apiKey của frontend, giống Rust transcribe_audio) chỉ là
 * dự phòng khi bridge không biết key; đích luôn là loopback cố định nên
 * không tạo bề mặt SSRF (browser vốn gửi được header qua proxy /v1).
 */
async function authHeaders(dir, extra = {}, clientKey = '') {
  const key = (await serverApiKey(dir)) || clientKey;
  return key ? { ...extra, Authorization: `Bearer ${key}` } : extra;
}

// ---------------------------------------------------------------------------
// File trạng thái
// ---------------------------------------------------------------------------

async function readInference(dir) {
  let text;
  try {
    text = await fs.readFile(inferencePath(dir), 'utf8');
  } catch (err) {
    // Chỉ "chưa có file" mới là mặc định; lỗi quyền/không phải file thì ném
    // để UI hiện lỗi thay vì âm thầm tưởng chưa cấu hình.
    if (err && err.code === 'ENOENT') return null;
    throw new Error(`Cannot read inference.json: ${err instanceof Error ? err.message : err}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.kind !== 'ollama' && parsed.kind !== 'custom') return null;
  return parsed;
}

export function inferenceFromFile(cfg) {
  // read_inference_config() của desktop: mặc định Ollama khi chưa có file.
  if (!cfg) return { kind: 'ollama', confirmed: true };
  const out = { kind: cfg.kind, confirmed: cfg.confirmed !== false };
  if (typeof cfg.model === 'string' && cfg.model) out.model = cfg.model;
  if (typeof cfg.host === 'string' && cfg.host) out.host = cfg.host;
  if (typeof cfg.engine === 'string' && cfg.engine) out.engine = cfg.engine;
  return out;
}

async function writeInference(dir, cfg) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = inferencePath(dir);
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, file);
}

async function readCloudKeys(dir) {
  let text;
  try {
    text = await fs.readFile(cloudKeysPath(dir), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return new Map();
    throw new Error(`Cannot read cloud-keys.env: ${err instanceof Error ? err.message : err}`);
  }
  const keys = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const name = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (name) keys.set(name, value);
  }
  return keys;
}

async function writeCloudKeys(dir, keys) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = cloudKeysPath(dir);
  const tmp = `${file}.tmp-${process.pid}`;
  const body = [...keys.entries()]
    .filter(([, value]) => value !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join('\n');
  await fs.writeFile(tmp, body ? `${body}\n` : '', { mode: 0o600 });
  await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, file);
}

// ---------------------------------------------------------------------------
// Gọi API nội bộ
// ---------------------------------------------------------------------------

function apiUrl(base, pathname) {
  return `${base.replace(/\/+$/, '')}${pathname}`;
}

async function readJson(res, what) {
  const body = await res.text();
  let parsed;
  let valid = false;
  try {
    parsed = JSON.parse(body);
    valid = true;
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const detail =
      valid && parsed && typeof parsed.detail === 'string' && parsed.detail
        ? parsed.detail
        : body || `HTTP ${res.status}`;
    throw new Error(`${what} failed (HTTP ${res.status}): ${detail}`);
  }
  if (!valid) throw new Error(`Invalid response from ${what} (HTTP ${res.status})`);
  return parsed;
}

async function getJson(base, pathname, what, dir) {
  let res;
  try {
    res = await fetch(apiUrl(base, pathname), {
      headers: await authHeaders(dir, {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new Error(`Connection failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return readJson(res, what);
}

/**
 * API loopback còn sống không: {ok, status}. status=0 là không kết nối được,
 * status=503 là server sống nhưng engine unhealthy (khác hẳn "đang khởi động").
 */
async function probeHealth(base, dir) {
  try {
    const res = await fetch(apiUrl(base, '/health'), {
      headers: await authHeaders(dir, {}),
      signal: AbortSignal.timeout(5_000),
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Tiến trình đang nghe cổng loopback có phải `jarvis serve` do máy này chạy không. */
async function loopbackServerOwned(dir, base) {
  try {
    const url = new URL(base);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return false;
    const state = JSON.parse(await fs.readFile(path.join(dir, 'server.json'), 'utf8'));
    const pid = Number(state && state.pid);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const cmdline = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
    return cmdline.includes('jarvis');
  } catch {
    // Không xác minh được chủ sở hữu -> coi như không phải của mình.
    return false;
  }
}

async function errorDetail(res) {
  const body = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed.detail === 'string' && parsed.detail) return parsed.detail;
  } catch {
    // not JSON
  }
  return body || `HTTP ${res.status}`;
}

// ---------------------------------------------------------------------------
// Inference source
// ---------------------------------------------------------------------------

/**
 * Giống normalize_host() trong lib.rs, thêm bước hạ scheme về lowercase để
 * `HTTP://host` (URL hợp lệ theo trình duyệt) không bị inference.py từ chối.
 */
export function normalizeHost(raw) {
  const value = String(raw ?? '').trim().replace(/\/+$/, '');
  const stripped = value.replace(/\/v1$/, '').replace(/\/+$/, '');
  return stripped.replace(/^([A-Za-z][A-Za-z0-9+.-]*):/, (m, scheme) => `${scheme.toLowerCase()}:`);
}

function engineKeyName(engine) {
  const normalized = String(engine || DEFAULT_CUSTOM_ENGINE)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${normalized || DEFAULT_CUSTOM_ENGINE.toUpperCase()}_API_KEY`;
}

function validateKeyName(name) {
  if (!name || name.length > 128 || !INVALID_KEY_NAME.test(name)) {
    throw new Error(`Invalid API key name: ${name}`);
  }
  return name;
}

function validateKeyValue(value) {
  // Rust chỉ trim rồi lưu; cloud-keys.env đọc bằng split('=', 1) nên dấu '='
  // trong key vẫn hợp lệ. Chặn xuống dòng để không phá định dạng dòng.
  if (/[\r\n]/.test(value)) throw new Error('API key must not contain line breaks.');
  if (value !== value.trim()) throw new Error('API key must not start or end with whitespace.');
  return value;
}

function validateHost(raw) {
  const host = normalizeHost(raw);
  if (!host) throw new Error('A server URL is required for a custom endpoint.');
  let url;
  try {
    url = new URL(host);
  } catch {
    throw new Error('The server URL is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The server URL must start with http:// or https://.');
  }
  if (!url.hostname) throw new Error('The server URL is not a valid URL.');
  if (url.username || url.password) {
    throw new Error('The server URL must not contain credentials.');
  }
  if (url.search || url.hash) {
    throw new Error('The server URL must not contain a query string or fragment.');
  }
  return host;
}

async function setInferenceSource(dir, args) {
  const kind = args.kind;
  if (kind !== 'ollama' && kind !== 'custom') {
    throw new Error(`Unknown inference source kind: ${JSON.stringify(kind)}`);
  }

  const cfg = {
    kind,
    // Rust: confirmed = !pending.unwrap_or(false). Bản desktop "pending" là
    // bước chờ managed backend chạy xong rồi tự chuyển confirmed; ở đây server
    // do dev.sh quản lý nên không có bước đó — lưu thẳng confirmed=true để
    // lần restart sau luôn áp dụng lựa chọn người dùng đã bấm Save.
    confirmed: true,
  };

  const model = typeof args.model === 'string' ? args.model.trim() : '';
  const hostIn = typeof args.host === 'string' ? args.host.trim() : '';
  const engine = typeof args.engine === 'string' ? args.engine.trim() : '';
  const apiKey = typeof args.apiKey === 'string' ? args.apiKey.trim() : '';

  if (kind === 'custom') {
    if (!hostIn) throw new Error('A server URL is required for a custom endpoint.');
    if (!model) throw new Error('A model name is required for a custom endpoint.');
    if (/\s/.test(model)) throw new Error('Model name must not contain whitespace.');
    if (engine && !ALLOWED_ENGINES.has(engine)) {
      throw new Error(`Unknown OpenAI-compatible engine: ${JSON.stringify(engine)}`);
    }
    cfg.model = model;
    cfg.host = validateHost(hostIn);
    cfg.engine = engine || DEFAULT_CUSTOM_ENGINE;
  } else if (model) {
    // Rust lưu model cho cả hai kind (model.filter(...)); Ollama không bắt buộc.
    if (/\s/.test(model)) throw new Error('Model name must not contain whitespace.');
    cfg.model = model;
  }

  // Lưu key ngay khi đã xác nhận (bridge luôn confirmed: server không có bước
  // managed-backend để chờ duyệt).
  if (apiKey && kind === 'custom') {
    if (/\s/.test(apiKey)) throw new Error('API key must not contain whitespace.');
    const keys = await readCloudKeys(dir);
    keys.set(engineKeyName(cfg.engine), validateKeyValue(apiKey));
    await writeCloudKeys(dir, keys);
  }

  await writeInference(dir, cfg);
  sourceResetDirs.delete(path.resolve(dir));
  return null;
}

async function resetInferenceSource(dir) {
  await fs.rm(inferencePath(dir), { force: true });
  // Người dùng vừa bấm "Change inference source": cho màn hình setup mở lại
  // chooser (bản desktop reset status về `awaiting_source`), thay vì đứng ở
  // màn chờ vô hạn với nguồn đã bị xoá.
  sourceResetDirs.add(path.resolve(dir));
  return null;
}

async function managedCloudKeyNames(dir) {
  const names = new Set(MANAGED_CLOUD_KEYS);
  const cfg = await readInference(dir);
  if (cfg && cfg.kind === 'custom') {
    const name = engineKeyName(cfg.engine || DEFAULT_CUSTOM_ENGINE);
    if (INVALID_KEY_NAME.test(name)) names.add(name);
  }
  return [...names].sort();
}

async function getCloudKeyStatus(dir) {
  const keys = await readCloudKeys(dir);
  const names = await managedCloudKeyNames(dir);
  return names.map((key) => ({ key, set: Boolean(keys.get(key)) }));
}

async function saveCloudKey(dir, base, args, opts = {}) {
  const keyName = validateKeyName(String(args.keyName ?? ''));
  const rawValue = String(args.keyValue ?? '');
  const value = rawValue.trim();
  if (value !== rawValue && value !== '') {
    // Desktop trims trước khi lưu; giữ đúng hành vi đó nhưng key rỗng = xoá.
    throw new Error('API key must not start or end with whitespace.');
  }
  if (value) validateKeyValue(value);

  const keys = await readCloudKeys(dir);
  if (value) keys.set(keyName, value);
  else keys.delete(keyName);
  await writeCloudKeys(dir, keys);

  // Chỉ gửi raw key tới tiến trình loopback do máy này sở hữu (server.json +
  // /proc cmdline), giống desktop chỉ reload con của chính nó — tránh gửi
  // thẳng key cho tiến trình lạ chiếm cổng 8000.
  try {
    if (opts.allowReload || (await loopbackServerOwned(dir, base))) {
      const res = await fetch(apiUrl(base, '/v1/cloud/reload'), {
        method: 'POST',
        headers: await authHeaders(dir, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ keys: { [keyName]: value } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`Cloud reload failed (HTTP ${res.status}): ${await errorDetail(res)}`);
      }
    }
  } catch (err) {
    throw new Error(
      `Saved to cloud-keys.env, but reloading the running server failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Chuyển file audio của Web Speech API
// ---------------------------------------------------------------------------

/** Key do frontend gửi kèm (Rust transcribe_audio nhận apiKey); chỉ dùng dự phòng. */
function clientApiKey(args) {
  return typeof args.apiKey === 'string' ? args.apiKey : '';
}

async function transcribeAudio(base, args, dir) {
  const raw = args.audioData;
  if (!Array.isArray(raw)) throw new Error('Invalid audio data.');
  const bytes = Buffer.from(raw);
  const filename = typeof args.filename === 'string' && args.filename ? args.filename : 'recording.webm';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/webm' }), filename);
  if (typeof args.hotwords === 'string' && args.hotwords.trim()) {
    form.append('hotwords', args.hotwords.trim());
  }
  if (typeof args.language === 'string' && args.language.trim()) {
    form.append('language', args.language.trim());
  }
  let res;
  try {
    res = await fetch(apiUrl(base, '/v1/speech/transcribe'), {
      method: 'POST',
      headers: await authHeaders(dir, {}, clientApiKey(args)),
      body: form,
    });
  } catch (err) {
    throw new Error(`Connection failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new Error(`Transcription failed (${res.status}): ${await errorDetail(res)}`);
  }
  return readJson(res, 'transcription');
}

// ---------------------------------------------------------------------------
// Bảng lệnh
// ---------------------------------------------------------------------------

const API_COMMANDS = {
  check_health: (args) => ({ path: '/health', what: 'health check' }),
  fetch_energy: () => ({ path: '/v1/telemetry/energy', what: 'energy' }),
  fetch_telemetry: () => ({ path: '/v1/telemetry/stats', what: 'telemetry' }),
  fetch_traces: (args) => ({
    path: `/v1/traces?limit=${encodeURIComponent(Number(args.limit) || 50)}`,
    what: 'traces',
  }),
  fetch_trace: (args, base) => ({
    path: `/v1/traces/${encodeURIComponent(String(args.traceId ?? ''))}`,
    what: 'trace',
  }),
  fetch_learning_stats: () => ({ path: '/v1/learning/stats', what: 'learning stats' }),
  fetch_learning_policy: () => ({ path: '/v1/learning/policy', what: 'learning policy' }),
  fetch_memory_stats: () => ({ path: '/v1/memory/stats', what: 'memory stats' }),
  fetch_agents: () => ({ path: '/v1/agents', what: 'agents' }),
  fetch_models: () => ({ path: '/v1/models', what: 'models' }),
  fetch_savings: () => ({ path: '/v1/savings', what: 'savings' }),
  speech_health: () => ({ path: '/v1/speech/health', what: 'speech health' }),
};

/**
 * Thực thi một lệnh Tauri. `opts` chỉ dùng cho test (home, apiBase).
 */
export async function handleInvoke(cmd, args = {}, opts = {}) {
  const dir = opts.home ?? configDir();
  // Luôn gọi API loopback; bỏ qua `apiUrl`/`apiKey` client gửi.
  const base = opts.apiBase ?? DEFAULT_API_BASE;
  const a = args && typeof args === 'object' ? args : {};

  if (cmd === 'get_api_base') {
    // Shim trình duyệt tự trả window.location.origin; đây chỉ là giá trị dự
    // phòng khi có caller gọi thẳng middleware.
    return base;
  }

  if (cmd === 'get_setup_status') {
    const cfg = await readInference(dir);
    const source = cfg && cfg.kind === 'custom' ? 'custom' : 'ollama';
    // Server do dev.sh/systemd quản lý, không có bước "chọn nguồn rồi bật".
    // Người dùng đổi nguồn trong Settings; màn hình setup không được chặn.
    // Ngoại lệ: vừa bấm "Change inference source" (reset) thì mở lại chooser
    // như bản desktop (SetupStatus::default() -> awaiting_source).
    const resetPending = sourceResetDirs.has(path.resolve(dir));
    const requiresSource = resetPending && !cfg;
    const resetPhase = requiresSource
      ? {
          phase: 'awaiting_source',
          detail: 'Choose where OpenJarvis should run models.',
          ollama_ready: false,
          server_ready: false,
          model_ready: false,
          error: null,
          source: 'unconfigured',
          requires_source: true,
        }
      : null;
    if (resetPhase) return resetPhase;
    const health = await probeHealth(base, dir);
    if (health.status === 503) {
      // Server sống nhưng engine không khỏe (vd. endpoint custom không kết nối
      // được) — báo lỗi thay vì "đang khởi động" mãi.
      return {
        phase: 'error',
        detail: 'Engine unhealthy',
        ollama_ready: true,
        server_ready: false,
        model_ready: true,
        error: 'Engine unhealthy — kiểm tra engine/endpoint trong cài đặt inference.',
        source,
        requires_source: requiresSource,
      };
    }
    if (!health.ok) {
      return {
        phase: 'starting',
        detail: 'Waiting for the API server...',
        ollama_ready: true,
        server_ready: false,
        model_ready: true,
        error: null,
        source,
        requires_source: requiresSource,
      };
    }
    return {
      phase: 'ready',
      detail: 'Ready',
      ollama_ready: true,
      server_ready: true,
      model_ready: true,
      error: null,
      source,
      requires_source: requiresSource,
    };
  }

  if (cmd === 'start_backend' || cmd === 'stop_backend') {
    // Server do dev.sh/systemd quản lý; UI không được tự bật/tắt tiến trình.
    return null;
  }

  if (cmd === 'reset_inference_source') return resetInferenceSource(dir);
  if (cmd === 'get_inference_source') return inferenceFromFile(await readInference(dir));
  if (cmd === 'set_inference_source') return setInferenceSource(dir, a);

  if (cmd === 'get_cloud_key_status') return getCloudKeyStatus(dir);
  if (cmd === 'save_cloud_key') return saveCloudKey(dir, base, a, { allowReload: opts.allowReload });

  if (cmd === 'pull_ollama_model') {
    const res = await fetch(apiUrl(base, '/v1/models/pull'), {
      method: 'POST',
      headers: await authHeaders(dir, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ model: String(a.modelName ?? '') }),
    });
    if (!res.ok) throw new Error(`Failed to pull model: ${await errorDetail(res)}`);
    return readJson(res, 'pull model');
  }

  if (cmd === 'delete_ollama_model') {
    const name = encodeURIComponent(String(a.modelName ?? ''));
    const res = await fetch(apiUrl(base, `/v1/models/${name}`), {
      method: 'DELETE',
      headers: await authHeaders(dir, {}),
    });
    if (!res.ok) throw new Error(`Failed to delete model: ${await errorDetail(res)}`);
    return { status: 'deleted', model: a.modelName };
  }

  if (cmd === 'search_memory') {
    const res = await fetch(apiUrl(base, '/v1/memory/search'), {
      method: 'POST',
      headers: await authHeaders(dir, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ query: String(a.query ?? ''), top_k: Number(a.topK) || 5 }),
    });
    return readJson(res, 'memory search');
  }

  if (cmd === 'transcribe_audio') return transcribeAudio(base, a, dir);

  if (cmd === 'submit_savings') {
    const supabaseUrl = String(a.supabaseUrl ?? '');
    const supabaseKey = String(a.supabaseKey ?? '');
    if (!supabaseUrl || !supabaseKey) return false;
    let url;
    try {
      url = new URL(supabaseUrl);
    } catch {
      throw new Error('Invalid leaderboard URL.');
    }
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.supabase.co')) {
      throw new Error('Leaderboard URL must be an https://*.supabase.co host.');
    }
    const res = await fetch(
      `${url.origin}/rest/v1/savings_entries?on_conflict=anon_id`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify(a.payload ?? {}),
      },
    );
    return res.ok;
  }

  if (cmd === 'get_overlay_conversation') return '[]';
  if (cmd === 'toggle_overlay' || cmd === 'hide_overlay') return null;

  const apiCommand = API_COMMANDS[cmd];
  if (apiCommand) {
    const { path: pathname, what } = apiCommand(a, base);
    return getJson(base, pathname, what, dir);
  }

  if (cmd.startsWith('plugin:')) {
    throw new Error(`Desktop plugin command "${cmd}" is not available in the web UI.`);
  }
  throw new Error(`Command "${cmd}" is not available in the web desktop bridge.`);
}

/** Lệnh mà bridge chấp nhận — dùng cho test/kiểm tra. */
export const KNOWN_COMMANDS = [
  'get_api_base',
  'get_setup_status',
  'start_backend',
  'stop_backend',
  'reset_inference_source',
  'get_inference_source',
  'set_inference_source',
  'get_cloud_key_status',
  'save_cloud_key',
  'pull_ollama_model',
  'delete_ollama_model',
  'search_memory',
  'transcribe_audio',
  'submit_savings',
  'get_overlay_conversation',
  'toggle_overlay',
  'hide_overlay',
  ...Object.keys(API_COMMANDS),
];
