// 场景事件引擎（scene.json events）：
//   click      —— 点击节点触发动作（select / clearSelection / toast / highlight / jump / script）
//   telemetry  —— 测点满足条件时触发（默认按上升沿，避免每次数据刷新重复弹窗）
//   script（P2-M3）—— Web Worker 沙箱执行 JS，受控动作经主线程白名单应用
import { Color3 } from '@babylonjs/core';
import { matchPattern, toBool } from './util.js';
import { resolveScriptCode } from './scriptSandbox.js';
import { nodeComponentEnabled, entityComponentEnabled } from './componentGate.js';

function findNodeRoot(mesh) {
  let cur = mesh;
  while (cur) {
    if (cur.metadata && cur.metadata.nodeId) return cur;
    cur = cur.parent;
  }
  return null;
}

function evalCondition(when, value, expected) {
  switch (when || 'truthy') {
    case 'truthy': return toBool(value);
    case 'falsy': return !toBool(value);
    case 'gt': return Number(value) > Number(expected);
    case 'gte': return Number(value) >= Number(expected);
    case 'lt': return Number(value) < Number(expected);
    case 'lte': return Number(value) <= Number(expected);
    case 'eq': return String(value) === String(expected);
    case 'neq': return String(value) !== String(expected);
    default: return false;
  }
}

export class EventEngine {
  constructor({
    sceneJson, roots, onSelect, onClear, onToast, onHighlight,
    onPick, onSelectNode, onFlyTo, onPlayAnimation, onEffect, selectionBus, getLabel, sandbox, getSnapshot, getNodes, getSelection,
  }) {
    this.sceneJson = sceneJson;
    this.roots = roots;
    this.onSelect = onSelect || (() => {});
    this.onClear = onClear || (() => {});
    this.onToast = onToast || (() => {});
    this.onHighlight = onHighlight || (() => {});
    this.onPick = onPick || null;
    this.onSelectNode = onSelectNode || null;
    this.onFlyTo = onFlyTo || null;
    this.onPlayAnimation = onPlayAnimation || null;
    this.onEffect = onEffect || null;
    this.selectionBus = selectionBus || null;
    this.getLabel = getLabel || ((e) => e);
    this.sandbox = sandbox || null;
    this.getSnapshot = getSnapshot || (() => ({}));
    this.getNodes = getNodes || (() => []);
    this.getSelection = getSelection || (() => (this.selectionBus ? this.selectionBus.get() : null));
    this.componentEventCount = 0;
    const rules = (sceneJson.events || []).filter((r) => r.enabled !== false);
    this.clickRules = rules.filter((r) => r.trigger && r.trigger.type === 'click');
    this.telemetryRules = rules.filter((r) => r.trigger && r.trigger.type === 'telemetry');
    this.edgeState = new Map();
    this.clickCount = 0;
    this.telemetryCount = 0;
    // 脚本统计与日志（供无头验证 / 调试面板消费）
    this.scriptRuns = 0;
    this.scriptErrors = 0;
    this.scriptLog = [];
    this._publishScriptStats();
  }

  _publishScriptStats(extra = {}) {
    if (typeof document === 'undefined' || !document.body) return;
    const b = document.body.dataset;
    b.scriptRuns = String(this.scriptRuns);
    b.scriptErrors = String(this.scriptErrors);
    const scriptActionCount = (this.sceneJson.events || []).reduce(
      (n, r) => n + (r.actions || []).filter((a) => a.type === 'script').length, 0,
    );
    b.scriptActions = String(scriptActionCount);
    b.scriptTable = String(Object.keys(this.sceneJson.scripts || {}).length);
    if (extra.actions !== undefined) b.scriptLastActions = extra.actions;
    if (extra.last !== undefined) b.scriptLast = extra.last;
  }

  handleClick(pickInfo) {
    const picked = pickInfo && pickInfo.pickedMesh;
    const root = picked ? findNodeRoot(picked) : null;
    const meta = (root && root.metadata) || null;

    if (!root) {
      this.onClear();
      return;
    }

    // P2.5-M1：点击 3D 节点先进入选中总线（无实体节点也可选中查看）；
    // 场景 click 规则随后执行，可继续覆盖为事件指定的目标。
    if (this.onPick) this.onPick({ nodeId: meta.nodeId, entity: meta.entityName || null });

    const targets = [meta.nodeId, meta.entityName, meta.kind].filter(Boolean);
    // v1.8：Events 组件禁用 → 该节点的 click 规则不触发（选中/拾取本身仍生效）
    const eventsOn = nodeComponentEnabled(this.sceneJson, meta.nodeId, 'events');
    let matched = false;
    if (eventsOn) {
      for (const rule of this.clickRules) {
        const pattern = (rule.trigger.match && rule.trigger.match.nodePattern) || '*';
        if (!targets.some((t) => matchPattern(pattern, t))) continue;
        matched = true;
        this._runActions(rule.actions, {
          triggerType: 'click',
          entity: meta.entityName || null,
          nodeId: meta.nodeId,
          key: null,
          value: null,
        });
      }
    }

    // 兼容旧行为：没有 onPick 时，未配置 click 规则则默认选中实体
    if (!this.onPick && !this.clickRules.length && !matched) {
      if (meta.entityName) this.onSelect(meta.entityName);
      else this.onClear();
    }
  }

  // ---- P2.5-M1：2D 组件事件（click / hover） ----
  handleComponentEvent(component, payload = {}) {
    if (!component) return 0;
    const triggerType = payload.triggerType === 'hover' ? 'hover' : 'click';
    let runs = 0;
    for (const evt of component.events || []) {
      if (!evt || evt.enabled === false) continue;
      if (!evt.trigger || evt.trigger.type !== triggerType) continue;
      runs++;
      this.componentEventCount++;
      this._runActions(evt.actions, {
        triggerType: 'component',
        component,
        componentEvent: evt,
        componentEventType: triggerType,
        binding: payload.binding || null,
        bindingIndex: payload.bindingIndex,
        entity: payload.entity || null,
        nodeId: payload.nodeId || null,
        key: payload.key || null,
        value: payload.value,
        dataIndex: payload.dataIndex,
        selection: this.getSelection(),
      });
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.componentEventRuns = String(this.componentEventCount);
      document.body.dataset.lastComponentEvent = JSON.stringify({
        componentId: component.id,
        trigger: triggerType,
        bindingIndex: payload.bindingIndex ?? null,
        entity: payload.entity || null,
        ts: Date.now(),
      });
    }
    return runs;
  }

  handleTelemetry(entity, values) {
    // v1.8：实体映射的全部节点都禁用 Events 组件 → 遥测事件不触发
    if (!entityComponentEnabled(this.sceneJson, entity, 'events')) return;
    for (const rule of this.telemetryRules) {
      const match = rule.trigger.match || {};
      if (match.entityPattern && !matchPattern(match.entityPattern, entity)) continue;
      if (match.key && values[match.key] === undefined) continue;
      const key = match.key || Object.keys(values)[0];
      if (!key || values[key] === undefined) continue;

      const active = evalCondition(rule.trigger.when, values[key], rule.trigger.value);
      const edgeKey = `${rule.id}|${entity}`;
      const prev = this.edgeState.get(edgeKey) || false;
      this.edgeState.set(edgeKey, active);
      if (!active || prev) continue;

      this.telemetryCount++;
      this._runActions(rule.actions, {
        triggerType: 'telemetry',
        entity,
        nodeId: null,
        key,
        value: values[key],
      });
    }
  }

  _runActions(actions, ctx) {
    for (const action of actions || []) {
      switch (action.type) {
        case 'select': {
          const hit = this._resolveActionTarget(action, ctx);
          if (hit) this._selectHit(hit);
          else if (ctx.entity || ctx.nodeId) this.onClear();
          break;
        }
        case 'selectNode': {
          const hit = this._resolveActionTarget(action, ctx);
          if (hit) this._selectHit(hit);
          else console.warn('[events] selectNode 目标未解析:', action.node || action.entity || '(当前选中)');
          break;
        }
        case 'clearSelection':
          this.onClear();
          break;
        case 'toast': {
          const label = ctx.entity
            ? this.getLabel(ctx.entity)
            : (ctx.component && (ctx.component.name || ctx.component.id)) || '';
          const message = String(action.message || '{label} 告警（{key}）')
            .replaceAll('{entity}', ctx.entity || '')
            .replaceAll('{key}', ctx.key || '')
            .replaceAll('{value}', ctx.value === null || ctx.value === undefined ? '' : String(ctx.value))
            .replaceAll('{label}', label)
            .replaceAll('{nodeId}', ctx.nodeId || '')
            .replaceAll('{component}', (ctx.component && (ctx.component.name || ctx.component.id)) || '');
          this.onToast(message, action.level || 'info', action.ttlMs ?? 4000);
          break;
        }
        case 'highlight': {
          const hit = (action.node || action.entity) ? this._resolveActionTarget(action, ctx) : null;
          this.onHighlight(hit ? { nodeId: hit.nodeId, entity: hit.entity } : ctx, action);
          break;
        }
        case 'highlightNode': {
          const hit = this._resolveActionTarget(action, ctx);
          if (hit) this.onHighlight({ nodeId: hit.nodeId, entity: hit.entity }, action);
          else console.warn('[events] highlightNode 目标未解析:', action.node || action.entity || '(当前选中)');
          break;
        }
        case 'flyTo': {
          const hit = this._resolveActionTarget(action, ctx);
          if (hit && this.onFlyTo) this.onFlyTo(hit, action);
          else if (!hit) console.warn('[events] flyTo 目标未解析:', action.node || action.entity || '(当前选中)');
          break;
        }
        case 'jump': {
          if (!action.url) break;
          let url = action.url;
          // 以 ? 开头的地址只覆盖同名参数，其余查询参数（demo / embed 等）保留
          if (url.startsWith('?')) {
            const merged = new URLSearchParams(location.search);
            for (const [k, v] of new URLSearchParams(url.slice(1))) merged.set(k, v);
            url = location.pathname + '?' + merged.toString();
          }
          try {
            const win = window.open(url, action.target || '_blank');
            if (win) win.opener = null;
          } catch (e) {
            console.warn('[events] jump 被拦截:', action.url, e);
          }
          break;
        }
        case 'script':
          this._runScript(action, ctx);
          break;
        case 'playAnimation': {
          if (!action.animation) break;
          if (this.onPlayAnimation) {
            this.onPlayAnimation(action.animation, {
              restart: action.restart !== false,
              weight: action.weight,
              speed: action.speed,
            });
          } else {
            console.warn('[events] 动画时间线未初始化，忽略 playAnimation:', action.animation);
          }
          break;
        }
        case 'effect': {
          // ②粒子增强：事件动作控制粒子（激活 / burst / 参数映射）
          if (!action.effect) break;
          if (this.onEffect) this.onEffect(action);
          else console.warn('[events] 特效引擎未初始化，忽略 effect:', action.effect);
          break;
        }
        default:
          break;
      }
    }
  }

  // ---- P2.5-M1：动作目标解析（节点 / 实体 / 孪生体 / $binding / $selection） ----
  _hitFromSelection(sel) {
    if (!sel) return null;
    if (sel.nodeId && this.roots.has(sel.nodeId)) {
      return { nodeId: sel.nodeId, entity: sel.entity || null, root: this.roots.get(sel.nodeId) };
    }
    if (sel.entity) return this._hitFromEntity(sel.entity);
    return null;
  }

  _hitFromEntity(entity) {
    const text = String(entity || '').trim();
    if (!text) return null;
    if (this.selectionBus) {
      const sel = this.selectionBus.resolve(text);
      if (sel && sel.nodeId && this.roots.has(sel.nodeId)) {
        return { nodeId: sel.nodeId, entity: sel.entity || text, root: this.roots.get(sel.nodeId) };
      }
    }
    const lower = text.toLowerCase();
    for (const [id, root] of this.roots) {
      const meta = root.metadata || {};
      if (meta.entityName && String(meta.entityName).toLowerCase() === lower) {
        return { nodeId: id, entity: meta.entityName, root };
      }
    }
    return null;
  }

  _resolveActionTarget(action = {}, ctx = {}) {
    const token = action.node || action.entity;
    if (token === '$selection') return this._hitFromSelection(this.getSelection());
    if (token === '$binding') {
      const entity = (ctx.binding && ctx.binding.entity) || ctx.entity;
      return entity ? this._hitFromEntity(entity) : this._hitFromSelection(this.getSelection());
    }
    if (token) return this._hitFromEntity(token);
    if (ctx.nodeId && this.roots.has(ctx.nodeId)) {
      return { nodeId: ctx.nodeId, entity: ctx.entity || null, root: this.roots.get(ctx.nodeId) };
    }
    if (ctx.entity) return this._hitFromEntity(ctx.entity);
    return this._hitFromSelection(this.getSelection());
  }

  _selectHit(hit) {
    if (!hit) return;
    if (this.onSelectNode) {
      this.onSelectNode({ nodeId: hit.nodeId, entity: hit.entity || null });
      return;
    }
    if (hit.entity) this.onSelect(hit.entity);
    else this.onClear();
  }

  // ---- P2-M3：脚本动作（Web Worker 沙箱） ----
  _runScript(action, ctx) {
    const code = resolveScriptCode(this.sceneJson, action);
    if (!code) {
      this.scriptErrors++;
      this._publishScriptStats({ last: JSON.stringify({ ok: false, error: '脚本为空或 scriptId 不存在' }) });
      console.warn('[events] script 动作缺少有效代码（script/scriptId）');
      return;
    }
    if (!this.sandbox) {
      this.scriptErrors++;
      console.warn('[events] 脚本沙箱未初始化，忽略 script 动作');
      return;
    }

    const event = {
      type: ctx.triggerType || 'manual',
      entity: ctx.entity || null,
      key: ctx.key ?? null,
      value: ctx.value ?? null,
      node: ctx.nodeId || null,
      component: ctx.component ? ctx.component.id : null,
      componentTrigger: ctx.componentEventType || null,
      bindingIndex: ctx.bindingIndex ?? null,
      ts: Date.now(),
    };
    this.scriptRuns++;
    this._publishScriptStats();

    this.sandbox.run(code, {
      event,
      entities: this.getSnapshot(),
      nodes: this.getNodes(),
      selection: this.getSelection(),
      timeoutMs: action.timeoutMs,
    }).then((res) => {
      if (res.ok) {
        for (const a of res.actions) this._applyScriptAction(a);
      } else {
        this.scriptErrors++;
        console.warn('[events] 脚本执行失败:', res.error);
        this.onToast(String('脚本执行失败：' + res.error).slice(0, 160), 'error', 5000);
      }
      this.scriptLog.push({
        ts: Date.now(),
        event,
        ok: !!res.ok,
        error: res.error || null,
        timedOut: !!res.timedOut,
        durationMs: res.durationMs,
        actions: res.actions,
        logs: res.logs,
      });
      if (this.scriptLog.length > 30) this.scriptLog.shift();
      this._publishScriptStats({
        actions: (res.actions || []).map((a) => a.type).join(','),
        last: JSON.stringify({
          ok: !!res.ok,
          error: res.error || null,
          timedOut: !!res.timedOut,
          ms: res.durationMs,
        }),
      });
    });
  }

  // 目标解析：节点 id 或实体名（不区分大小写）
  _resolveTarget(target) {
    const t = String(target || '').trim();
    if (!t) return null;
    if (this.roots.has(t)) {
      const root = this.roots.get(t);
      return { nodeId: t, entity: (root.metadata && root.metadata.entityName) || null, root };
    }
    const lower = t.toLowerCase();
    for (const [id, root] of this.roots) {
      const meta = root.metadata || {};
      if (meta.entityName && String(meta.entityName).toLowerCase() === lower) {
        return { nodeId: id, entity: meta.entityName, root };
      }
    }
    console.warn('[events] 脚本目标不存在:', t);
    return null;
  }

  _applyScriptAction(a) {
    if (!a || !a.type) return;
    switch (a.type) {
      case 'select':
      case 'selectNode': {
        const raw = a.target === '$selection' ? null : a.target;
        const hit = raw ? this._hitFromEntity(raw) : this._hitFromSelection(this.getSelection());
        if (hit) this._selectHit(hit);
        break;
      }
      case 'clearSelection':
        this.onClear();
        break;
      case 'highlight': {
        const hit = this._resolveTarget(a.target);
        if (hit) this.onHighlight({ nodeId: hit.nodeId, entity: hit.entity }, { color: a.color, ttlMs: a.ttlMs });
        break;
      }
      case 'flyTo': {
        const hit = this._resolveTarget(a.target);
        if (hit && this.onFlyTo) this.onFlyTo(hit, { color: a.color, ttlMs: a.ttlMs });
        break;
      }
      case 'toast': {
        const level = ['info', 'warning', 'error'].includes(a.level) ? a.level : 'info';
        const ttl = Number.isFinite(Number(a.ttlMs)) ? Number(a.ttlMs) : 4000;
        this.onToast(String(a.message ?? '').slice(0, 300), level, ttl);
        break;
      }
      case 'setNodeProperty': {
        const hit = this._resolveTarget(a.target);
        if (hit) this._setNodeProperty(hit.root, String(a.path || ''), a.value);
        break;
      }
      case 'playAnimation': {
        if (!a.animation) break;
        if (this.onPlayAnimation) {
          this.onPlayAnimation(String(a.animation), {
            restart: a.restart !== false,
            weight: a.weight,
            speed: a.speed,
          });
        } else {
          console.warn('[events] 动画时间线未初始化，忽略脚本 playAnimation:', a.animation);
        }
        break;
      }
      case 'stopAnimations': {
        if (this.onStopAnimations) this.onStopAnimations(Array.isArray(a.ids) ? a.ids : null);
        break;
      }
      case 'effect': {
        if (!a.effect) break;
        if (this.onEffect) this.onEffect(a);
        else console.warn('[events] 特效引擎未初始化，忽略脚本 effect:', a.effect);
        break;
      }
      default:
        if (a.type === 'overflow') console.warn('[events] 脚本动作超过上限，已截断');
        break;
    }
  }

  // setNodeProperty 白名单：可见性 / 基础变换 / 材质通道（运行时即时生效，不写回 scene.json）
  _setNodeProperty(root, path, value) {
    const WHITELIST = /^(visible|position\.[xyz]|rotation\.[xyz]|scaling\.[xyz]|material\.(alpha|baseColor|emissiveColor))$/;
    if (!WHITELIST.test(path)) {
      console.warn('[events] setNodeProperty 路径不在白名单:', path);
      return;
    }
    if (path === 'visible') {
      root.setEnabled(value !== false);
      return;
    }
    const tr = /^(position|rotation|scaling)\.([xyz])$/.exec(path);
    if (tr) {
      root[tr[1]][tr[2]] = Number(value) || 0;
      return;
    }
    const ma = /^material\.(alpha|baseColor|emissiveColor)$/.exec(path);
    if (ma) {
      const meshes = [root];
      if (root.getChildMeshes) meshes.push(...root.getChildMeshes());
      for (const mesh of meshes) {
        const mat = mesh.material;
        if (!mat) continue;
        if (ma[1] === 'alpha') {
          mat.alpha = Math.max(0, Math.min(1, Number(value) || 0));
        } else {
          let color = null;
          try { color = Color3.FromHexString(String(value)); } catch (_) { color = null; }
          if (!color) break;
          if (ma[1] === 'emissiveColor' && 'emissiveColor' in mat) mat.emissiveColor = color;
          else if (ma[1] === 'baseColor') {
            if ('albedoColor' in mat) mat.albedoColor = color;
            else if ('diffuseColor' in mat) mat.diffuseColor = color;
          }
        }
      }
    }
  }
}
