// Studio 孪生体面板状态（P3-M1）。
// 数据源：/api/twins → data/twins/{types,instances}/*.json（Studio 服务端 Ajv + 语义校验）。
// 保存后服务端会同步重建 viewer/public|dist/twins/twins.json，供 Runtime 静态加载。
import { reactive, watch } from 'vue';
import {
  normalizeTwinType,
  normalizeTwinInstance,
  validateTwinType,
  validateTwinInstance,
  cloneJson,
} from '@viewer/src/runtime/twins.js';
import { tryEvaluateExpression } from '@viewer/src/runtime/twinExpr.js';

export const twinState = reactive({
  ready: false,
  loading: false,
  saving: false,
  error: '',
  types: [],
  instances: [],
  selectedTypeId: '',
  selectedInstanceId: '',
  savedTypeId: '',
  savedInstanceId: '',
  typeDraft: null,
  instanceDraft: null,
  errors: [],
  message: '',
  messageLevel: 'info',
  tbDevices: [],
  tbLoading: false,
  tbError: '',
});

let messageTimer = null;

export function setTwinMessage(text, level = 'info', ttl = 5000) {
  twinState.message = text;
  twinState.messageLevel = level;
  clearTimeout(messageTimer);
  if (ttl > 0) {
    messageTimer = setTimeout(() => {
      if (twinState.message === text) twinState.message = '';
    }, ttl);
  }
}

function watchDatasets() {
  if (typeof document === 'undefined') return;
  watch(() => twinState.types.length, (v) => { document.body.dataset.twinTypes = String(v || 0); }, { immediate: true });
  watch(() => twinState.instances.length, (v) => { document.body.dataset.twinInstances = String(v || 0); }, { immediate: true });
  watch(() => !!twinState.typeDraft, (v) => { document.body.dataset.twinDraftType = v ? '1' : '0'; }, { immediate: true });
  watch(() => !!twinState.instanceDraft, (v) => { document.body.dataset.twinDraftInstance = v ? '1' : '0'; }, { immediate: true });
  watch(() => twinState.tbDevices.length, (v) => { document.body.dataset.twinTbDevices = String(v || 0); }, { immediate: true });
}
watchDatasets();

function uniqueId(prefix) {
  const used = new Set([
    ...twinState.types.map((t) => t.id),
    ...twinState.instances.map((i) => i.id),
    twinState.typeDraft && twinState.typeDraft.id,
    twinState.instanceDraft && twinState.instanceDraft.id,
  ].filter(Boolean));
  let n = 1;
  while (used.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

export async function loadTwins() {
  twinState.loading = true;
  twinState.error = '';
  try {
    const res = await fetch('/api/twins', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    twinState.types = data.types || [];
    twinState.instances = data.instances || [];
    twinState.ready = true;
    const keepType = twinState.selectedTypeId && twinState.types.some((t) => t.id === twinState.selectedTypeId);
    const keepInst = twinState.selectedInstanceId && twinState.instances.some((i) => i.id === twinState.selectedInstanceId);
    if (keepType) selectType(twinState.selectedTypeId);
    else if (twinState.types.length) selectType(twinState.types[0].id);
    if (keepInst) selectInstance(twinState.selectedInstanceId);
    else if (twinState.instances.length) selectInstance(twinState.instances[0].id);
    return true;
  } catch (e) {
    twinState.error = e && e.message ? e.message : String(e);
    setTwinMessage('孪生体加载失败：' + twinState.error, 'error', 6000);
    return false;
  } finally {
    twinState.loading = false;
  }
}

export function selectType(id) {
  const found = twinState.types.find((t) => t.id === id) || null;
  if (!found) {
    twinState.selectedTypeId = '';
    twinState.savedTypeId = '';
    twinState.typeDraft = null;
    return null;
  }
  twinState.selectedTypeId = found.id;
  twinState.savedTypeId = found.id;
  twinState.typeDraft = cloneJson(found);
  twinState.errors = [];
  return twinState.typeDraft;
}

export function selectInstance(id) {
  const found = twinState.instances.find((i) => i.id === id) || null;
  if (!found) {
    twinState.selectedInstanceId = '';
    twinState.savedInstanceId = '';
    twinState.instanceDraft = null;
    return null;
  }
  twinState.selectedInstanceId = found.id;
  twinState.savedInstanceId = found.id;
  twinState.instanceDraft = cloneJson(found);
  twinState.errors = [];
  return twinState.instanceDraft;
}

export function newType() {
  twinState.selectedTypeId = '';
  twinState.savedTypeId = '';
  twinState.typeDraft = normalizeTwinType({
    schemaVersion: 1,
    id: uniqueId('twin-type'),
    name: '新建孪生类型',
    description: '',
    attributes: { constant: [], sensed: [], business: [] },
    events: [],
    behaviors: [],
  });
  twinState.errors = [];
  setTwinMessage('已创建类型草稿，编辑后点击“保存类型”', 'info', 3500);
  return twinState.typeDraft;
}

export function newInstance(typeId = twinState.selectedTypeId || (twinState.types[0] && twinState.types[0].id)) {
  if (!typeId) {
    setTwinMessage('请先创建孪生体类型', 'warning', 4000);
    return null;
  }
  const id = uniqueId('twin-inst');
  const deviceName = (twinState.tbDevices[0] && twinState.tbDevices[0].name) || 'Pump-01';
  twinState.selectedInstanceId = '';
  twinState.savedInstanceId = '';
  twinState.instanceDraft = normalizeTwinInstance({
    schemaVersion: 1,
    id,
    name: '新建孪生实例',
    typeId,
    deviceName,
    sceneNode: '',
    enabled: true,
    constantOverrides: {},
    createdAt: new Date().toISOString(),
  });
  twinState.errors = [];
  setTwinMessage('已创建实例草稿，绑定设备后点击“保存实例”', 'info', 3500);
  return twinState.instanceDraft;
}

function apiErrorDetail(data, res) {
  const detail = (data && data.errors || []).map((e) => `${e.path} ${e.message}`).join('；');
  return (data && data.error ? data.error : `HTTP ${res.status}`) + (detail ? ` · ${detail}` : '');
}

export async function saveType() {
  const draft = twinState.typeDraft;
  if (!draft) return false;
  const normalized = normalizeTwinType(draft);
  const errors = validateTwinType(normalized);
  if (errors.length) {
    twinState.errors = errors;
    setTwinMessage(`类型校验失败（${errors.length} 项），未保存`, 'error', 6000);
    return false;
  }
  // 类型 id 变更前必须没有实例引用旧 id，否则新 id 保存后旧文件无法安全删除
  const oldId = twinState.savedTypeId;
  if (oldId && normalized.id !== oldId) {
    const users = twinState.instances.filter((i) => i.typeId === oldId);
    if (users.length) {
      twinState.errors = [{
        path: '/id',
        message: `类型 id 变更被阻止：${users.length} 个实例仍引用 ${oldId}（${users.map((i) => i.id).join(', ')}），请先迁移或删除实例`,
      }];
      setTwinMessage('类型 id 变更被阻止：仍有实例引用旧 id', 'error', 7000);
      return false;
    }
  }
  twinState.saving = true;
  try {
    const res = await fetch('/api/twin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'type', data: normalized }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      twinState.errors = data.errors || [{ path: '/', message: data.error || String(res.status) }];
      setTwinMessage('类型保存失败：' + apiErrorDetail(data, res), 'error', 8000);
      return false;
    }
    const oldId = twinState.savedTypeId;
    if (oldId && oldId !== data.id) {
      const del = await fetch(`/api/twin?kind=type&id=${encodeURIComponent(oldId)}`, { method: 'DELETE' });
      if (!del.ok) {
        const info = await del.json().catch(() => ({}));
        setTwinMessage(`类型已保存，但旧 id ${oldId} 未删除：${info.error || del.status}`, 'warning', 8000);
      }
    }
    twinState.errors = [];
    await loadTwins();
    selectType(data.id);
    setTwinMessage(`类型已保存：${data.id}（bundle 已同步 public + dist）`, 'info', 5000);
    return true;
  } catch (e) {
    setTwinMessage('类型保存失败：' + (e && e.message ? e.message : e), 'error', 7000);
    return false;
  } finally {
    twinState.saving = false;
  }
}

export async function saveInstance() {
  const draft = twinState.instanceDraft;
  if (!draft) return false;
  const normalized = normalizeTwinInstance(draft);
  const type = twinState.types.find((t) => t.id === normalized.typeId) || null;
  if (!type) {
    twinState.errors = [{ path: '/typeId', message: `类型不存在：${normalized.typeId || '（空）'}` }];
    setTwinMessage('实例保存失败：类型不存在', 'error', 6000);
    return false;
  }
  const errors = validateTwinInstance(normalized, type);
  if (errors.length) {
    twinState.errors = errors;
    setTwinMessage(`实例校验失败（${errors.length} 项），未保存`, 'error', 6000);
    return false;
  }
  twinState.saving = true;
  try {
    const res = await fetch('/api/twin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'instance', data: normalized }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      twinState.errors = data.errors || [{ path: '/', message: data.error || String(res.status) }];
      setTwinMessage('实例保存失败：' + apiErrorDetail(data, res), 'error', 8000);
      return false;
    }
    const oldId = twinState.savedInstanceId;
    if (oldId && oldId !== data.id) {
      await fetch(`/api/twin?kind=instance&id=${encodeURIComponent(oldId)}`, { method: 'DELETE' });
    }
    twinState.errors = [];
    await loadTwins();
    selectInstance(data.id);
    setTwinMessage(`实例已保存：${data.id} → 设备 ${normalized.deviceName}`, 'info', 5000);
    return true;
  } catch (e) {
    setTwinMessage('实例保存失败：' + (e && e.message ? e.message : e), 'error', 7000);
    return false;
  } finally {
    twinState.saving = false;
  }
}

export async function deleteType(id) {
  const res = await fetch(`/api/twin?kind=type&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    setTwinMessage('删除类型失败：' + (data.error || res.status), 'error', 6000);
    return false;
  }
  if (twinState.selectedTypeId === id) twinState.selectedTypeId = '';
  await loadTwins();
  setTwinMessage(`类型已删除：${id}`, 'info', 4000);
  return true;
}

export async function deleteInstance(id) {
  const res = await fetch(`/api/twin?kind=instance&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    setTwinMessage('删除实例失败：' + (data.error || res.status), 'error', 6000);
    return false;
  }
  if (twinState.selectedInstanceId === id) twinState.selectedInstanceId = '';
  await loadTwins();
  setTwinMessage(`实例已删除：${id}`, 'info', 4000);
  return true;
}

export async function fetchTbDevices() {
  twinState.tbLoading = true;
  twinState.tbError = '';
  try {
    const res = await fetch('/api/tb/devices', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    twinState.tbDevices = data.devices || [];
    setTwinMessage(`已从 ThingsBoard 拉取 ${twinState.tbDevices.length} 个设备`, 'info', 4000);
    return twinState.tbDevices;
  } catch (e) {
    twinState.tbError = e && e.message ? e.message : String(e);
    setTwinMessage('ThingsBoard 设备拉取失败：' + twinState.tbError, 'error', 7000);
    return [];
  } finally {
    twinState.tbLoading = false;
  }
}

export function getTwin(kind, id) {
  const list = kind === 'type' ? twinState.types : twinState.instances;
  return list.find((x) => x.id === id) || null;
}

// 导出返回 { filename, text }；面板按钮 / 无头验证共用
export function exportTwin(kind, id) {
  const data = getTwin(kind, id)
    || (kind === 'type' ? twinState.typeDraft : twinState.instanceDraft);
  if (!data) return null;
  const suffix = kind === 'type' ? 'twin-type' : 'twin-instance';
  return {
    filename: `${data.id || 'draft'}.${suffix}.json`,
    text: JSON.stringify(data, null, 2) + '\n',
  };
}

export function detectTwinKind(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.attributes && data.id) return 'type';
  if (data.typeId && data.deviceName && data.id) return 'instance';
  return null;
}

export async function importTwinText(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    setTwinMessage('导入失败：不是合法 JSON', 'error', 5000);
    return false;
  }
  const kind = detectTwinKind(data);
  if (!kind) {
    setTwinMessage('导入失败：无法识别类型（需含 attributes）或实例（需含 typeId/deviceName）', 'error', 6000);
    return false;
  }
  const normalized = kind === 'type' ? normalizeTwinType(data) : normalizeTwinInstance(data);
  twinState.saving = true;
  try {
    const res = await fetch('/api/twin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, data: normalized }),
    });
    const result = await res.json();
    if (!res.ok || !result.ok) {
      twinState.errors = result.errors || [{ path: '/', message: result.error || String(res.status) }];
      setTwinMessage('导入失败：' + apiErrorDetail(result, res), 'error', 8000);
      return false;
    }
    await loadTwins();
    if (kind === 'type') selectType(result.id);
    else selectInstance(result.id);
    setTwinMessage(`已导入${kind === 'type' ? '类型' : '实例'}：${result.id}`, 'info', 5000);
    return true;
  } catch (e) {
    setTwinMessage('导入失败：' + (e && e.message ? e.message : e), 'error', 6000);
    return false;
  } finally {
    twinState.saving = false;
  }
}

export async function importTwinFile(file) {
  const text = await file.text();
  return importTwinText(text);
}

export function validateDraft(kind = 'type') {
  if (kind === 'type') {
    return twinState.typeDraft ? validateTwinType(normalizeTwinType(twinState.typeDraft)) : [];
  }
  if (!twinState.instanceDraft) return [];
  const type = twinState.types.find((t) => t.id === twinState.instanceDraft.typeId) || null;
  return validateTwinInstance(normalizeTwinInstance(twinState.instanceDraft), type);
}

export function previewExpression(expr, scope = {}) {
  return tryEvaluateExpression(expr, scope);
}

if (typeof window !== 'undefined') {
  window.__DT_TWINS__ = {
    state: twinState,
    loadTwins,
    selectType,
    selectInstance,
    newType,
    newInstance,
    saveType,
    saveInstance,
    deleteType,
    deleteInstance,
    fetchTbDevices,
    exportTwin,
    importTwinText,
    importTwinFile,
    validateDraft,
    previewExpression,
    getTwin,
  };
}
