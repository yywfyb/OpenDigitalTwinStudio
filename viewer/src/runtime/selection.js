// 选中总线（P2.5-M1）：统一 Runtime 的选中状态（3D 节点 id / 绑定实体 / 孪生体）。
// 3D 点击、2D 组件事件、脚本 setSelection 都经这里更新；订阅者（HUD/2D 跟随组件/外部页面）通过
// subscribe 或 window 的 `dt-selection` CustomEvent 接收广播。

function lower(v) {
  return String(v || '').toLowerCase();
}

export class SelectionBus {
  constructor({ roots, entityRoots, twinEngine = null } = {}) {
    this.roots = roots || new Map();
    this.entityRoots = entityRoots || new Map();
    this.twinEngine = twinEngine || null;
    this.current = null;
    this.key = '';
    this.version = 0;
    this.listeners = new Set();
  }

  _nodeSelection(nodeId, extra = {}) {
    if (!this.roots.has(nodeId)) return null;
    const root = this.roots.get(nodeId);
    const meta = (root && root.metadata) || {};
    const entity = extra.entity !== undefined ? extra.entity : (meta.entityName || null);
    return {
      nodeId,
      entity,
      dataEntity: entity,
      twinId: extra.twinId || null,
    };
  }

  _entitySelection(entity) {
    const rec = this.entityRoots.get(lower(entity));
    if (!rec) return null;
    return { nodeId: rec.nodeId, entity: rec.entity, dataEntity: rec.entity, twinId: null };
  }

  _twinSelection(id) {
    const twinId = String(id || '').trim();
    if (!twinId) return null;
    let nodeId = null;
    let entity = `twin:${twinId}`;
    let dataEntity = null;
    const inst = this.twinEngine && this.twinEngine.getInstance
      ? this.twinEngine.getInstance(twinId)
      : null;
    if (inst && inst.deviceName) {
      dataEntity = inst.deviceName;
      const rec = this.entityRoots.get(lower(inst.deviceName));
      if (rec) nodeId = rec.nodeId;
    }
    return { nodeId, entity, dataEntity, twinId };
  }

  // 目标：节点 id / 实体名 / twin://<id> / twin:<id> / {nodeId, entity, twinId}
  resolve(target) {
    if (target === null || target === undefined || target === '') return null;
    if (typeof target === 'object') {
      if (target.twinId) return this._twinSelection(target.twinId);
      if (target.entity && /^twin:/.test(String(target.entity))) {
        return this._twinSelection(String(target.entity).replace(/^twin:\/\//, '').replace(/^twin:/, '').split('/')[0]);
      }
      if (target.nodeId) {
        const hit = this._nodeSelection(String(target.nodeId), { entity: target.entity });
        if (hit) return hit;
      }
      if (target.entity) {
        const hit = this._entitySelection(target.entity);
        if (hit) return { ...hit, entity: target.entity };
      }
      return null;
    }

    const text = String(target).trim();
    if (!text) return null;
    if (text.startsWith('twin://')) {
      return this._twinSelection(text.slice('twin://'.length).split('/')[0]);
    }
    if (lower(text).startsWith('twin:')) {
      return this._twinSelection(text.slice(5).split('/')[0]);
    }
    if (this.roots.has(text)) return this._nodeSelection(text);
    const byEntity = this._entitySelection(text);
    if (byEntity) return byEntity;
    return null;
  }

  select(target, { source = 'api' } = {}) {
    const next = this.resolve(target);
    const key = next ? `${next.nodeId || ''}|${next.entity || ''}|${next.twinId || ''}` : '';
    if (key === this.key) return false;
    this.current = next;
    this.key = key;
    this.version++;
    this._emit(source);
    return true;
  }

  clear({ source = 'api' } = {}) {
    if (!this.current) return false;
    this.current = null;
    this.key = '';
    this.version++;
    this._emit(source);
    return true;
  }

  get() {
    return this.current ? { ...this.current } : null;
  }

  subscribe(fn, { immediate = true } = {}) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    if (immediate) {
      try { fn(this.get(), this.version); } catch (e) { console.warn('[selection] 订阅回调失败:', e); }
    }
    return () => this.listeners.delete(fn);
  }

  _emit(source) {
    const detail = {
      selection: this.get(),
      version: this.version,
      source: String(source || 'api'),
      ts: Date.now(),
    };
    if (typeof document !== 'undefined' && document.body) {
      const b = document.body.dataset;
      const sel = detail.selection || {};
      b.selectionVersion = String(this.version);
      b.selectionNode = sel.nodeId || '';
      b.selectionEntity = sel.entity || '';
      b.selectionTwin = sel.twinId || '';
      b.selectionDataEntity = sel.dataEntity || '';
      b.selectionSource = detail.source;
      try {
        b.lastSelectionEvent = JSON.stringify({
          version: this.version,
          source: detail.source,
          nodeId: sel.nodeId || null,
          entity: sel.entity || null,
          twinId: sel.twinId || null,
          dataEntity: sel.dataEntity || null,
          ts: detail.ts,
        });
      } catch (_) { /* ignore */ }
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('dt-selection', { detail }));
      } catch (_) { /* ignore */ }
    }
    for (const fn of this.listeners) {
      try { fn(detail.selection, this.version, detail); } catch (e) { console.warn('[selection] 回调失败:', e); }
    }
  }
}
