// 静态演示版（GitHub Pages）运行时开关与工具。
// - 构建期由 Vite define 注入 __DT_DEMO__：本地完整版（vite.config.js）为 false，
//   静态演示版（vite.demo.config.js）为 true；本地完整版行为与本文件引入前完全一致。
// - 演示版没有 Node 后端：/api/* 由 src/demo/demoBackend.js 在浏览器内应答，
//   场景与草稿存于 localStorage，Runtime（viewer）发布在站点根目录，Studio 在 /studio/ 子路径。
export const IS_DEMO = typeof __DT_DEMO__ !== 'undefined' && __DT_DEMO__ === true;

// Runtime（viewer）静态站点基地址：本地完整版固定 127.0.0.1:5180；
// 演示版为 Studio 页面所在目录的上一级（Pages 站点根，如 https://<user>.github.io/OpenDigitalTwinStudio/）。
export function viewerBaseUrl() {
  if (!IS_DEMO) return 'http://127.0.0.1:5180/';
  return new URL('../', window.location.href).href;
}

// 演示版场景保存在浏览器 localStorage（键 odts-demo:scene:<file>），Runtime 通过
// ?scene=demo-local:<file> 读取（见 viewer/src/runtime/loadScene.js）。
export function demoLocalSceneUrl(file) {
  return `${viewerBaseUrl()}?demo=1&scene=demo-local:${encodeURIComponent(file)}`;
}

// 场景内资源路径在两种形态间转换（仅演示版使用）：
// - 规范形态（scene.json 落盘/导出的形态）：/models/x.glb、/assets/textures/x.png
// - 演示形态（Studio 页面位于 /studio/ 子路径，需要相对路径才能命中站点根资源）：../models/x.glb
// 注意：只改字符串「开头」，避免误伤脚本等其它文本内容。
export function mapAssetUrls(value, toDemo) {
  if (typeof value === 'string') {
    if (toDemo) {
      return value.startsWith('/models/') || value.startsWith('/assets/') ? '..' + value : value;
    }
    return value.startsWith('../models/') || value.startsWith('../assets/') ? value.slice(2) : value;
  }
  if (Array.isArray(value)) return value.map((v) => mapAssetUrls(v, toDemo));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapAssetUrls(v, toDemo);
    return out;
  }
  return value;
}
