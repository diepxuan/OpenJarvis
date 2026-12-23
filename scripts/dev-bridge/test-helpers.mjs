// Helper cho test: mô phỏng phần Python `inference.py` quyết định serve args,
// để kiểm tra rule "pending chưa được áp dụng" khớp với CLI thật.

/**
 * Cùng logic với inference.serve_args(): trả [] khi kind không hợp lệ,
 * thiếu model (custom) hoặc confirmed === false.
 */
export function serveArgsFromConfig(cfg) {
  if (!cfg) return [];
  if (cfg.confirmed === false) return [];
  if (cfg.kind === 'ollama') {
    return cfg.model ? ['--engine', 'ollama', '--model', cfg.model] : ['--engine', 'ollama'];
  }
  if (cfg.kind !== 'custom') return [];
  if (!cfg.host || !cfg.model) return [];
  const engine = cfg.engine || 'lmstudio';
  if (!['lmstudio', 'vllm', 'sglang', 'llamacpp', 'mlx'].includes(engine)) return [];
  return ['--engine', engine, '--model', cfg.model];
}
