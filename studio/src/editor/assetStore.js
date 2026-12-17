// 2D 资源库上传资产状态（P2.6-M1）。
// 文件落盘 viewer/public|dist/assets/library/uploads，元数据在 data/library/manifest.json，
// 由 studio/vite.config.js 的 /api/assets 提供 list/upload/delete。
import { reactive } from 'vue';

export const assetState = reactive({
  loaded: false,
  loading: false,
  uploading: false,
  error: '',
  uploads: [],
});

let inflight = null;

export async function loadAssets({ force = false } = {}) {
  if (assetState.loading && inflight) return inflight;
  if (assetState.loaded && !force) return assetState.uploads;
  assetState.loading = true;
  assetState.error = '';
  inflight = (async () => {
    try {
      const res = await fetch('/api/assets', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      assetState.uploads = Array.isArray(data.assets) ? data.assets : [];
      assetState.loaded = true;
      return assetState.uploads;
    } catch (e) {
      assetState.error = '资源列表加载失败：' + (e?.message || String(e));
      assetState.loaded = true;
      return assetState.uploads;
    } finally {
      assetState.loading = false;
      inflight = null;
    }
  })();
  return inflight;
}

export function ensureAssetsLoaded() {
  if (assetState.loaded) return Promise.resolve(assetState.uploads);
  return loadAssets();
}

export async function uploadAsset(file) {
  if (!file) return null;
  const name = file.name || 'upload';
  if (!/\.(png|jpe?g|webp|svg)$/i.test(name)) {
    assetState.error = '仅支持 PNG / JPG / WebP / SVG 图片';
    return null;
  }
  if (file.size > 5 * 1024 * 1024) {
    assetState.error = '图片超过 5MB 限制';
    return null;
  }
  assetState.uploading = true;
  assetState.error = '';
  try {
    const res = await fetch('/api/assets?name=' + encodeURIComponent(name), {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.asset) {
      assetState.uploads = [data.asset, ...assetState.uploads.filter((a) => a.id !== data.asset.id)];
      assetState.loaded = true;
    } else {
      await loadAssets({ force: true });
    }
    return data.asset || null;
  } catch (e) {
    assetState.error = '上传失败：' + (e?.message || String(e));
    return null;
  } finally {
    assetState.uploading = false;
  }
}

export async function deleteAsset(assetOrId) {
  const id = typeof assetOrId === 'string' ? assetOrId : assetOrId?.id;
  if (!id) return false;
  assetState.error = '';
  try {
    const res = await fetch('/api/assets?id=' + encodeURIComponent(id), { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    assetState.uploads = assetState.uploads.filter((a) => a.id !== id);
    return true;
  } catch (e) {
    assetState.error = '删除失败：' + (e?.message || String(e));
    return false;
  }
}
