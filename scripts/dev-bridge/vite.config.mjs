// Config bọc ngoài frontend/vite.config.ts để bật Desktop Bridge.
// Dùng bởi dev.sh: `npm run dev -- --config ../scripts/dev-bridge/vite.config.mjs`.
//
// Chỉ bọc — không chép lại nội dung config upstream. Khi upstream đổi
// frontend/vite.config.ts (proxy, plugin, build), bản này tự theo vì import
// trực tiếp file gốc.

import base from '../../frontend/vite.config.ts';
import { desktopBridge } from './vite.mjs';

export default {
  ...base,
  plugins: [...(base.plugins ?? []), desktopBridge()],
};
