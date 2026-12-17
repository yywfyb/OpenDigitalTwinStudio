// 事件编排 v2 引擎（scene.schema.json v1.9）：
//   - variables：会话变量（内存态，不持久化）
//   - orchestrations：触发器（load/click/hover/selection/telemetry/variable/interval/custom）
//     + 动作树（if/else、delay、sequence、emit、script 沙箱、setVariable、setComponentProp、deviceRpc …）
//   - 条件表达式：twinExpr 安全求值器（白名单函数 + 只读属性访问，无任意执行）
//   - 保护：步数/嵌套/延时/emit 深度/并发与速率限制；错误只记录不崩溃
//   - 日志：每次触发记录编排 id、触发源、动作结果/错误、耗时（Runtime 调试面板 / Studio 调试）
import { Color3 } from '@babylonjs/core';
import { matchPattern, toBool } from './util.js';
import { evaluateExpression } from './twinExpr.js';
import { resolveScriptCode } from './scriptSandbox.js';
import { nodeComponentEnabled, entityComponentEnabled } from './componentGate.js';

export const ORCH_LIMITS = {
  MAX_DELAY_MS: 60000,
  MIN_INTERVAL_MS: 100,
  MAX_STEPS: 300,
  MAX_DEPTH: 16,
  MAX_EMIT_DEPTH: 4,
  MAX_ACTIVE_RUNS: 24,
  MAX_RUNS_PER_SEC: 120,
  MAX_LOGS: 100,
  MAX_ACTION_TRACE: 40,
  MAX_EXPR_CACHE: 300,
};

const VAR_DEFAULTS = { number: 0, string: '', boolean: false, json: {} };

function cloneJson(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return value;
  }
}

export class VariableStore {
  constructor(defs = []) {
    this.defs = new Map();
    this.byId = new Map();
    this.values = {};
    for (const def of defs || []) {
      if (!def || !def.name) continue;
      this.defs.set(def.name, def);
      if (def.id) this.byId.set(def.id, def.name);
      this.values[def.name] = this.coerce(def, def.initial);
    }
  }

  coerce(def, value) {
    const type = (def && def.type) || 'number';
    if (type === 'number') {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }
    if (type === 'boolean') return toBool(value);
    if (type === 'string') return value === null || value === undefined ? '' : String(value);
    return value === undefined ? {} : cloneJson(value);
  }

  resolve(ref) {
    const text = String(ref || '');
    if (this.defs.has(text)) return this.defs.get(text);
    const name = this.byId.get(text);
    return name ? this.defs.get(name) : null;
  }

  get(name) {
    const def = this.resolve(name);
    return def ? this.values[def.name] : undefined;
  }

  set(ref, value) {
    const def = this.resolve(ref);
    if (!def) throw new Error(`变量不存在：${ref}`);
    const next = this.coerce(def, value);
    const prev = this.values[def.name];
    const changed = JSON.stringify(prev) !== JSON.stringify(next);
    this.values[def.name] = next;
    return { name: def.name, def, prev, value: next, changed };
  }

  snapshot() {
    return { ...this.values };
  }
}

export class OrchestrationEngine {
  constructor({
    sceneJson, roots, selectionBus, uiLayer, sandbox,
    onSelect, onSelectNode, onClear, onToast, onHighlight, onFlyTo, onPlayAnimation, onEffect, getLabel,
    getSnapshot, getNodes, getSelection,
  }) {
    this.sceneJson = sceneJson;
    this.roots = roots;
    this.selectionBus = selectionBus || null;
    this.uiLayer = uiLayer || null;
    this.sandbox = sandbox || null;
    this.onSelect = onSelect || (() => {});
    this.onSelectNode = onSelectNode || null;
    this.onClear = onClear || (() => {});
    this.onToast = onToast || (() => {});
    this.onHighlight = onHighlight || (() => {});
    this.onFlyTo = onFlyTo || null;
    this.onPlayAnimation = onPlayAnimation || null;
    this.onEffect = onEffect || null;
    this.getLabel = getLabel || ((e) => e);
    this.getSnapshot = getSnapshot || (() => ({}));
    this.getNodes = getNodes || (() => []);
    this.getSelection = getSelection || (() => (this.selectionBus ? this.selectionBus.get() : null));

    this.variables = new VariableStore(sceneJson.variables || []);
    this.config = sceneJson.orchestrationConfig || {};
    this.orchestrations = (sceneJson.orchestrations || []).filter((o) => o && o.id && o.trigger);
    this.byId = new Map(this.orchestrations.map((o) => [o.id, o]));
    this.logs = [];
    this.runs = [];
    this.runSeq = 0;
    this.runCount = 0;
    this.errorCount = 0;
    this.activeRuns = 0;
    this._recentRuns = [];
    this._exprCache = new Map();
    this._edgeState = new Map();
    this._intervalTimers = [];
    this._started = false;
    this._hoverNode = null;
    this._rpcTransport = null;
    this.onLog = null;
    this._publishStats();
  }

  // ======== 生命周期 ========
  start() {
    if (this._started) return 0;
    this._started = true;
    const loadList = this.orchestrations.filter((o) => o.enabled !== false && o.trigger.type === 'load');
    for (const orch of loadList) {
      this.trigger(orch, { triggerType: 'load', event: { type: 'load', ts: Date.now() } });
    }
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'interval') continue;
      const ms = Math.max(ORCH_LIMITS.MIN_INTERVAL_MS, Number(orch.trigger.ms) || 1000);
      const timer = setInterval(() => {
        this.trigger(orch, {
          triggerType: 'interval',
          event: { type: 'interval', value: ms, ts: Date.now() },
        });
      }, ms);
      this._intervalTimers.push(timer);
    }
    this._publishStats();
    return loadList.length;
  }

  stop() {
    for (const t of this._intervalTimers) clearInterval(t);
    this._intervalTimers = [];
    this._started = false;
  }

  // ======== 触发器 ========
  handleClick({ nodeId = null, entity = null, kind = null } = {}) {
    if (nodeId && !nodeComponentEnabled(this.sceneJson, nodeId, 'events')) return 0;
    const targets = [nodeId, entity, kind].filter(Boolean);
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'click' || !this._nodeMatch(orch.trigger, targets)) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'click',
        nodeId,
        entity,
        event: { type: 'click', node: nodeId, entity, kind, ts: Date.now() },
      });
    }
    return runs;
  }

  // 3D hover：由 main 的指针移动拾取调用（进入新节点时调用一次）
  handleHover({ nodeId = null, entity = null, kind = null } = {}) {
    const key = nodeId || entity || '';
    if (!key || key === this._hoverNode) return 0;
    this._hoverNode = key;
    if (nodeId && !nodeComponentEnabled(this.sceneJson, nodeId, 'events')) return 0;
    const targets = [nodeId, entity, kind].filter(Boolean);
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'hover') continue;
      if (orch.trigger.match && orch.trigger.match.component) continue; // 2D 专配
      if (!this._nodeMatch(orch.trigger, targets)) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'hover',
        nodeId,
        entity,
        event: { type: 'hover', node: nodeId, entity, kind, ts: Date.now() },
      });
    }
    return runs;
  }

  handleHoverEnd() {
    this._hoverNode = null;
  }

  handleComponent(payload = {}) {
    const comp = payload.component;
    if (!comp) return 0;
    const type = payload.triggerType === 'hover' ? 'hover' : 'click';
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== type) continue;
      const match = orch.trigger.match || {};
      if (match.component && !matchPattern(match.component, comp.id) && !matchPattern(match.component, comp.name || '')) continue;
      if (!match.component && match.nodePattern) continue; // 显式配了节点模式：只走 3D
      runs++;
      this.trigger(orch, {
        triggerType: type,
        entity: payload.entity || null,
        component: comp,
        binding: payload.binding || null,
        key: payload.key || null,
        value: payload.value,
        event: {
          type: type === 'hover' ? 'componentHover' : 'componentClick',
          component: comp.id,
          entity: payload.entity || null,
          key: payload.key || null,
          value: payload.value,
          bindingIndex: payload.bindingIndex ?? null,
          ts: Date.now(),
        },
      });
    }
    return runs;
  }

  handleSelection(sel) {
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'selection') continue;
      const mode = orch.trigger.mode || 'any';
      if (mode === 'selected' && !sel) continue;
      if (mode === 'cleared' && sel) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'selection',
        entity: sel ? sel.entity || null : null,
        nodeId: sel ? sel.nodeId || null : null,
        event: {
          type: 'selection',
          entity: sel ? sel.entity || null : null,
          node: sel ? sel.nodeId || null : null,
          twinId: sel ? sel.twinId || null : null,
          cleared: !sel,
          ts: Date.now(),
        },
      });
    }
    return runs;
  }

  handleTelemetry(entity, values) {
    if (!entityComponentEnabled(this.sceneJson, entity, 'events')) return 0;
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'telemetry') continue;
      const t = orch.trigger;
      const match = t.match || {};
      if (match.entityPattern && !matchPattern(match.entityPattern, entity)) continue;
      if (match.key && values[match.key] === undefined) continue;
      const key = match.key || Object.keys(values || {})[0];
      if (!key || values[key] === undefined) continue;
      const value = values[key];
      const edge = t.edge || 'rising';
      const stateKey = `${orch.id}|${entity}|${key}`;
      const prevState = this._edgeState.get(stateKey);
      let fire = false;
      try {
        const active = this._whenActive(t, value);
        if (edge === 'each') fire = !!active || !t.when;
        else if (edge === 'change') fire = !prevState || prevState.value !== value;
        else fire = active && !(prevState && prevState.active);
        this._edgeState.set(stateKey, { value, active });
      } catch (e) {
        this._recordTriggerError(orch, e);
        continue;
      }
      if (!fire) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'telemetry',
        entity,
        key,
        value,
        event: { type: 'telemetry', entity, key, value, ts: Date.now() },
      });
    }
    return runs;
  }

  _onVariableChanged(name, value, prev) {
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'variable') continue;
      const t = orch.trigger;
      if (t.name && t.name !== name) continue;
      const edge = t.edge || (t.when ? 'rising' : 'change');
      const stateKey = `var|${orch.id}|${name}`;
      const prevState = this._edgeState.get(stateKey);
      let fire = false;
      try {
        const active = t.when ? this._whenActive(t, value) : true;
        if (edge === 'each') fire = active;
        else if (edge === 'rising') fire = active && !(prevState && prevState.active);
        else fire = JSON.stringify(prev) !== JSON.stringify(value) && active;
        this._edgeState.set(stateKey, { value, active });
      } catch (e) {
        this._recordTriggerError(orch, e);
        continue;
      }
      if (!fire) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'variable',
        value,
        event: { type: 'variable', name, value, prev, ts: Date.now() },
      });
    }
    return runs;
  }

  handleCustom(name, detail = null, { depth = 0 } = {}) {
    const eventName = String(name || '');
    if (!eventName) return 0;
    if (depth > ORCH_LIMITS.MAX_EMIT_DEPTH) {
      this._pushLog({
        ts: Date.now(),
        orchestration: '(emit)',
        trigger: 'custom',
        ok: false,
        error: `emit 深度超过上限（${ORCH_LIMITS.MAX_EMIT_DEPTH}）：${eventName}`,
        durationMs: 0,
        steps: 0,
        actions: [],
      });
      return 0;
    }
    let runs = 0;
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'custom') continue;
      const pat = orch.trigger.name || '*';
      if (!matchPattern(pat, eventName)) continue;
      runs++;
      this.trigger(orch, {
        triggerType: 'custom',
        value: detail,
        emitDepth: depth,
        event: { type: 'custom', custom: eventName, detail, ts: Date.now() },
      });
    }
    return runs;
  }

  async emitCustom(name, detail = null, depth = 0) {
    return this.handleCustom(name, detail, { depth });
  }

  // 动作 emitEvent 使用：等待所有匹配编排执行完毕（深度已由调用方校验）
  async emitCustomAndWait(name, detail = null, depth = 0) {
    const eventName = String(name || '');
    if (!eventName) return 0;
    if (depth > ORCH_LIMITS.MAX_EMIT_DEPTH) {
      throw new Error(`emit 深度超过上限（${ORCH_LIMITS.MAX_EMIT_DEPTH}）：${eventName}`);
    }
    const runs = [];
    for (const orch of this.orchestrations) {
      if (orch.enabled === false || orch.trigger.type !== 'custom') continue;
      const pat = orch.trigger.name || '*';
      if (!matchPattern(pat, eventName)) continue;
      const run = this.trigger(orch, {
        triggerType: 'custom',
        value: detail,
        emitDepth: depth,
        event: { type: 'custom', custom: eventName, detail, ts: Date.now() },
      });
      if (run) runs.push(run);
    }
    await Promise.all(runs.map((r) => r.promise));
    return runs.length;
  }

  // ======== 执行 ========
  _nodeMatch(trigger, targets) {
    const match = trigger.match || {};
    const pattern = match.nodePattern || match.entityPattern || '*';
    if (!targets.length) return match.nodePattern === '*' || (match.nodePattern === undefined && match.entityPattern === undefined);
    return targets.some((t) => matchPattern(pattern, t));
  }

  _whenActive(trigger, value) {
    switch (trigger.when || 'truthy') {
      case 'truthy': return toBool(value);
      case 'falsy': return !toBool(value);
      case 'gt': return Number(value) > Number(trigger.value);
      case 'gte': return Number(value) >= Number(trigger.value);
      case 'lt': return Number(value) < Number(trigger.value);
      case 'lte': return Number(value) <= Number(trigger.value);
      case 'eq': return String(value) === String(trigger.value);
      case 'neq': return String(value) !== String(trigger.value);
      default: return false;
    }
  }

  trigger(orch, ctx = {}) {
    if (!orch || !orch.id) return null;
    const now = Date.now();
    // 并发/速率保护（变量回环、emit 循环等）
    if (this.activeRuns >= ORCH_LIMITS.MAX_ACTIVE_RUNS) {
      this._pushLog({
        ts: now, orchestration: orch.id, trigger: ctx.triggerType || '?', ok: false,
        error: `并发执行超过上限（${ORCH_LIMITS.MAX_ACTIVE_RUNS}），已丢弃`, durationMs: 0, steps: 0, actions: [],
      });
      return null;
    }
    this._recentRuns = this._recentRuns.filter((t) => now - t < 1000);
    if (this._recentRuns.length >= ORCH_LIMITS.MAX_RUNS_PER_SEC) {
      this._pushLog({
        ts: now, orchestration: orch.id, trigger: ctx.triggerType || '?', ok: false,
        error: `触发速率超过上限（${ORCH_LIMITS.MAX_RUNS_PER_SEC}/s），疑似循环，已丢弃`, durationMs: 0, steps: 0, actions: [],
      });
      return null;
    }
    this._recentRuns.push(now);
    this.activeRuns++;
    this.runCount++;

    const run = {
      id: ++this.runSeq,
      orchestration: orch.id,
      trigger: ctx.triggerType || orch.trigger.type,
      startedAt: now,
      started: performance.now(),
      steps: 0,
      emitDepth: Number(ctx.emitDepth) || 0,
      actions: [],
      errors: [],
      ok: true,
    };
    this.runs.push(run);
    if (this.runs.length > 60) this.runs.shift();
    if (!this.runsById) this.runsById = new Map();
    this.runsById.set(run.id, run);

    const promise = (async () => {
      const executeCtx = {
        ...ctx,
        run,
        emitDepth: run.emitDepth,
        selection: this.getSelection(),
      };
      try {
        if (orch.condition) {
          const pass = this.evalExpr(orch.condition, executeCtx, `编排「${orch.id}」条件`);
          if (!pass) {
            run.skipped = true;
            run.ok = true;
            return;
          }
        }
        await this._execActions(orch.actions || [], executeCtx, 0);
      } catch (e) {
        run.errors.push(String((e && e.message) || e));
        run.ok = false;
      } finally {
        run.durationMs = Math.round((performance.now() - run.started) * 10) / 10;
        run.endedAt = Date.now();
        run.ok = run.ok && run.errors.length === 0;
        if (!run.ok) this.errorCount++;
        this.activeRuns--;
        this._pushLog({
          ts: run.startedAt,
          orchestration: orch.id,
          trigger: run.trigger,
          ok: run.ok,
          skipped: !!run.skipped,
          durationMs: run.durationMs,
          steps: run.steps,
          errors: run.errors.slice(0, 6),
          actions: run.actions.slice(0, ORCH_LIMITS.MAX_ACTION_TRACE).map((a) => ({
            type: a.type, ok: a.ok, ms: a.ms, error: a.error || null,
          })),
        });
        this._publishStats();
      }
    })();
    run.promise = promise;
    return run;
  }

  async _execActions(actions, ctx, depth) {
    if (!Array.isArray(actions)) return;
    if (depth > ORCH_LIMITS.MAX_DEPTH) throw new Error(`动作嵌套超过上限（${ORCH_LIMITS.MAX_DEPTH}）`);
    for (const action of actions) {
      if (action) await this._execAction(action, ctx, depth);
    }
  }

  async _execAction(action, ctx, depth) {
    ctx.run.steps++;
    if (ctx.run.steps > ORCH_LIMITS.MAX_STEPS) {
      throw new Error(`单次编排步数超过上限（${ORCH_LIMITS.MAX_STEPS}）`);
    }
    const rec = { type: action.type, ok: true };
    const t0 = performance.now();
    ctx.run.actions.push(rec);
    try {
      await this._dispatchAction(action, ctx, depth);
    } catch (e) {
      rec.ok = false;
      rec.error = String((e && e.message) || e);
      ctx.run.errors.push(`[${action.type}] ${rec.error}`);
    } finally {
      rec.ms = Math.round((performance.now() - t0) * 10) / 10;
    }
  }

  async _dispatchAction(action, ctx, depth) {
    switch (action.type) {
      case 'select': {
        const hit = this._resolveTarget(action, ctx);
        if (hit) this._selectHit(hit);
        else if (ctx.entity || ctx.nodeId) this.onClear();
        break;
      }
      case 'selectNode': {
        const hit = this._resolveTarget(action, ctx);
        if (hit) this._selectHit(hit);
        else console.warn('[orch] selectNode 目标未解析:', action.node || action.entity || '(当前选中)');
        break;
      }
      case 'clearSelection':
        this.onClear();
        break;
      case 'toast': {
        const label = ctx.entity ? this.getLabel(ctx.entity)
          : (ctx.component && (ctx.component.name || ctx.component.id)) || '';
        const message = String(action.message || '{label} 告警（{key}）')
          .replaceAll('{entity}', ctx.entity || '')
          .replaceAll('{key}', ctx.key || '')
          .replaceAll('{value}', ctx.value === null || ctx.value === undefined ? '' : String(ctx.value))
          .replaceAll('{label}', label)
          .replaceAll('{nodeId}', ctx.nodeId || '')
          .replaceAll('{component}', (ctx.component && (ctx.component.name || ctx.component.id)) || '')
          .replaceAll('{variable}', action.variable || '');
        this.onToast(message, action.level || 'info', action.ttlMs ?? 4000);
        break;
      }
      case 'highlight': {
        const hit = (action.node || action.entity) ? this._resolveTarget(action, ctx) : null;
        this.onHighlight(hit ? { nodeId: hit.nodeId, entity: hit.entity } : ctx, action);
        break;
      }
      case 'highlightNode': {
        const hit = this._resolveTarget(action, ctx);
        if (hit) this.onHighlight({ nodeId: hit.nodeId, entity: hit.entity }, action);
        else console.warn('[orch] highlightNode 目标未解析:', action.node || action.entity || '(当前选中)');
        break;
      }
      case 'flyTo': {
        const hit = this._resolveTarget(action, ctx);
        if (hit && this.onFlyTo) this.onFlyTo(hit, action);
        else if (!hit) console.warn('[orch] flyTo 目标未解析:', action.node || action.entity || '(当前选中)');
        break;
      }
      case 'jump': {
        if (!action.url) break;
        try {
          const win = window.open(action.url, action.target || '_blank');
          if (win) win.opener = null;
        } catch (e) {
          console.warn('[orch] jump 被拦截:', action.url, e);
        }
        break;
      }
      case 'playAnimation': {
        if (!action.animation) break;
        if (this.onPlayAnimation) {
          this.onPlayAnimation(action.animation, {
            restart: action.restart !== false,
            weight: action.weight,
            speed: action.speed,
          });
        } else console.warn('[orch] 动画时间线未初始化，忽略 playAnimation:', action.animation);
        break;
      }
      case 'effect': {
        // ②粒子增强：事件/数据驱动 —— 激活开关、burst、参数映射（valueExpr 支持遥测映射）
        if (!action.effect) throw new Error('effect 动作缺少 effect');
        if (!this.onEffect) throw new Error('特效引擎未初始化');
        const payload = { ...action };
        if (action.valueExpr) payload.value = this.evalExpr(action.valueExpr, ctx, 'effect valueExpr');
        this.onEffect(payload);
        break;
      }
      case 'script':
        await this._runScript(action, ctx);
        break;
      case 'setVariable':
        this._setVariable(action, ctx);
        break;
      case 'setNodeVisible': {
        const hit = this._resolveTarget(action, ctx);
        if (!hit) throw new Error(`目标不存在：${action.node || action.entity || '(当前选中)'}`);
        hit.root.setEnabled(action.visible !== false);
        break;
      }
      case 'setNodeProperty': {
        const hit = this._resolveTarget(action, ctx);
        if (!hit) throw new Error(`目标不存在：${action.node || action.entity || '(当前选中)'}`);
        const value = action.valueExpr ? this.evalExpr(action.valueExpr, ctx, 'setNodeProperty valueExpr') : action.value;
        this._setNodeProperty(hit.root, String(action.path || ''), value);
        break;
      }
      case 'setComponentProp': {
        if (!this.uiLayer) throw new Error('2D 渲染层未初始化');
        if (!action.component) throw new Error('setComponentProp 缺少 component');
        const value = action.valueExpr ? this.evalExpr(action.valueExpr, ctx, 'setComponentProp valueExpr') : action.value;
        this.uiLayer.setComponentProp(action.component, action.path, value);
        break;
      }
      case 'deviceRpc':
        await this._runDeviceRpc(action, ctx);
        break;
      case 'emitEvent': {
        if (!action.event) throw new Error('emitEvent 缺少事件名');
        const nextDepth = (ctx.emitDepth || 0) + 1;
        if (nextDepth > ORCH_LIMITS.MAX_EMIT_DEPTH) {
          throw new Error(`emit 深度超过上限（${ORCH_LIMITS.MAX_EMIT_DEPTH}），已阻止：${action.event}`);
        }
        await this.emitCustomAndWait(action.event, action.detail ?? null, nextDepth);
        break;
      }
      case 'delay': {
        const ms = Math.max(0, Math.min(ORCH_LIMITS.MAX_DELAY_MS, Number(action.ms) || 0));
        await new Promise((resolve) => setTimeout(resolve, ms));
        break;
      }
      case 'if': {
        if (!action.condition) throw new Error('if 缺少 condition');
        const pass = this.evalExpr(action.condition, ctx, 'if 条件');
        const branch = pass ? action.then : action.else;
        await this._execActions(branch || [], ctx, depth + 1);
        break;
      }
      case 'sequence':
        await this._execActions(action.actions || [], ctx, depth + 1);
        break;
      default:
        console.warn('[orch] 未支持的动作类型:', action.type);
        break;
    }
  }

  // ======== 变量 ========
  _setVariable(action, ctx) {
    if (!action.variable) throw new Error('setVariable 缺少变量名');
    const value = action.valueExpr ? this.evalExpr(action.valueExpr, ctx, 'setVariable valueExpr') : action.value;
    const res = this.variables.set(action.variable, value);
    if (res.changed) {
      // 异步触发 variable 编排，避免动作栈内递归
      setTimeout(() => {
        try {
          this._onVariableChanged(res.name, res.value, res.prev);
        } catch (e) {
          console.warn('[orch] variable 触发器执行失败:', e);
        }
      }, 0);
      this._publishStats();
    }
    return res;
  }

  setVariable(name, value) {
    const res = this.variables.set(name, value);
    if (res.changed) {
      setTimeout(() => this._onVariableChanged(res.name, res.value, res.prev), 0);
      this._publishStats();
    }
    return res.value;
  }

  // ======== 表达式 ========
  buildScope(ctx = {}) {
    return {
      telemetry: this.getSnapshot(),
      variables: this.variables.snapshot(),
      selection: this.getSelection() || { nodeId: null, entity: null, twinId: null },
      event: ctx.event || {},
    };
  }

  evalExpr(source, ctx, title = '表达式') {
    const text = String(source || '').trim();
    if (!text) throw new Error(`${title}为空`);
    let fn = this._exprCache.get(text);
    if (!fn) {
      if (this._exprCache.size > ORCH_LIMITS.MAX_EXPR_CACHE) this._exprCache.clear();
      fn = (scope) => evaluateExpression(text, scope);
      this._exprCache.set(text, fn);
    }
    return fn(this.buildScope(ctx));
  }

  // ======== 脚本（Web Worker 沙箱） ========
  async _runScript(action, ctx) {
    const code = resolveScriptCode(this.sceneJson, action);
    if (!code) throw new Error('脚本为空或 scriptId 不存在');
    if (!this.sandbox) throw new Error('脚本沙箱未初始化');
    const event = {
      type: ctx.triggerType || 'manual',
      entity: ctx.entity || null,
      key: ctx.key ?? null,
      value: ctx.value ?? null,
      node: ctx.nodeId || null,
      component: ctx.component ? ctx.component.id : null,
      componentTrigger: ctx.triggerType === 'hover' ? 'hover' : null,
      bindingIndex: ctx.bindingIndex ?? null,
      ts: Date.now(),
    };
    const res = await this.sandbox.run(code, {
      event,
      entities: this.getSnapshot(),
      nodes: this.getNodes(),
      selection: this.getSelection(),
      timeoutMs: action.timeoutMs,
    });
    if (!res.ok) throw new Error(`脚本执行失败：${res.error}`);
    for (const a of res.actions || []) this._applyScriptAction(a);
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
        const hit = this._resolveEntity(a.target);
        if (hit) this.onHighlight({ nodeId: hit.nodeId, entity: hit.entity }, { color: a.color, ttlMs: a.ttlMs });
        break;
      }
      case 'flyTo': {
        const hit = this._resolveEntity(a.target);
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
        const hit = this._resolveEntity(a.target);
        if (hit) this._setNodeProperty(hit.root, String(a.path || ''), a.value);
        break;
      }
      case 'playAnimation': {
        if (a.animation && this.onPlayAnimation) {
          this.onPlayAnimation(String(a.animation), {
            restart: a.restart !== false,
            weight: a.weight,
            speed: a.speed,
          });
        }
        break;
      }
      case 'setVariable': {
        try {
          this.setVariable(a.variable || a.name, a.value);
        } catch (e) {
          console.warn('[orch] 脚本 setVariable 失败:', e.message);
        }
        break;
      }
      case 'stopAnimations': {
        if (this.onStopAnimations) this.onStopAnimations(Array.isArray(a.ids) ? a.ids : null);
        break;
      }
      case 'effect': {
        if (a.effect && this.onEffect) this.onEffect(a);
        else console.warn('[orch] 特效引擎未初始化或缺少 effect，忽略脚本 effect:', a.effect);
        break;
      }
      default:
        break;
    }
  }

  // ======== deviceRpc（默认禁用 + 白名单） ========
  setRpcTransport(fn) {
    this._rpcTransport = typeof fn === 'function' ? fn : null;
  }

  rpcAllowed(device, method) {
    const cfg = this.config && this.config.deviceRpc;
    if (!cfg || cfg.enabled !== true) return { ok: false, error: 'deviceRpc 未启用（orchestrationConfig.deviceRpc.enabled=false）' };
    const allow = Array.isArray(cfg.allow) ? cfg.allow : [];
    if (!allow.length) return { ok: false, error: 'deviceRpc 白名单为空' };
    if (allow.some((e) => e && matchPattern(e.devicePattern || '', device) && matchPattern(e.methodPattern || '', method))) {
      return { ok: true };
    }
    return { ok: false, error: `deviceRpc 不在白名单：${device} / ${method}` };
  }

  async _runDeviceRpc(action, ctx) {
    const device = String(action.device || '');
    const method = String(action.method || '');
    if (!device || !method) throw new Error('deviceRpc 缺少 device/method');
    const allowed = this.rpcAllowed(device, method);
    if (!allowed.ok) throw new Error(allowed.error);
    if (!this._rpcTransport) throw new Error('deviceRpc 未配置传输通道（Runtime 未注入 transport）');
    const timeoutMs = Math.max(100, Math.min(10000, Number(action.timeoutMs) || 5000));
    const params = action.params && typeof action.params === 'object' ? action.params : {};
    const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`deviceRpc 超时（${timeoutMs}ms）`)), timeoutMs));
    let result;
    try {
      result = await Promise.race([
        Promise.resolve(this._rpcTransport({ device, method, params, timeoutMs, ctx: { event: ctx.event } })),
        timer,
      ]);
    } catch (e) {
      throw new Error(`deviceRpc 调用失败：${(e && e.message) || e}`);
    }
    if (action.assign) {
      try {
        this.variables.set(action.assign, result);
      } catch (e) {
        console.warn('[orch] deviceRpc assign 变量不存在:', action.assign);
      }
    }
    this._publishStats();
  }

  // ======== 目标解析（与 events 引擎规则一致） ========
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

  _resolveEntity(target) {
    const t = String(target || '').trim();
    if (!t) return null;
    if (this.roots.has(t)) {
      const root = this.roots.get(t);
      return { nodeId: t, entity: (root.metadata && root.metadata.entityName) || null, root };
    }
    return this._hitFromEntity(t);
  }

  _resolveTarget(action = {}, ctx = {}) {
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

  // setNodeProperty 白名单：可见性 / 基础变换 / 材质通道（运行时即时生效，不写回 scene.json）
  _setNodeProperty(root, path, value) {
    const WHITELIST = /^(visible|position\.[xyz]|rotation\.[xyz]|scaling\.[xyz]|material\.(alpha|baseColor|emissiveColor))$/;
    if (!WHITELIST.test(path)) throw new Error(`setNodeProperty 路径不在白名单：${path}`);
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

  // ======== 日志 / 统计 ========
  _recordTriggerError(orch, e) {
    this.errorCount++;
    this._pushLog({
      ts: Date.now(),
      orchestration: orch.id,
      trigger: orch.trigger.type,
      ok: false,
      error: `触发器条件错误：${(e && e.message) || e}`,
      durationMs: 0,
      steps: 0,
      actions: [],
    });
  }

  _pushLog(entry) {
    this.logs.push(entry);
    if (this.logs.length > ORCH_LIMITS.MAX_LOGS) this.logs.shift();
    if (typeof this.onLog === 'function') {
      try { this.onLog(entry); } catch (_) { /* ignore */ }
    }
  }

  _publishStats() {
    if (typeof document === 'undefined' || !document.body) return;
    const b = document.body.dataset;
    b.orchestrations = String(this.orchestrations.length);
    b.variables = String(this.variables.defs.size);
    b.orchestrationRuns = String(this.runCount);
    b.orchestrationErrors = String(this.errorCount);
    try {
      b.orchestrationVars = JSON.stringify(this.variables.snapshot());
      b.orchestrationLogs = JSON.stringify(this.logs.slice(-8));
      b.orchestrationLastRun = this.logs.length ? JSON.stringify(this.logs[this.logs.length - 1]) : '';
    } catch (_) { /* ignore */ }
  }

  debug() {
    return {
      started: this._started,
      orchestrations: this.orchestrations.length,
      runs: this.runCount,
      errors: this.errorCount,
      activeRuns: this.activeRuns,
      variables: this.variables.snapshot(),
      logs: this.logs.slice(-20),
    };
  }

  triggerById(id, extra = {}) {
    const orch = this.byId.get(String(id || ''));
    if (!orch) return null;
    return this.trigger(orch, {
      triggerType: 'manual',
      entity: extra.entity || null,
      nodeId: extra.nodeId || null,
      component: extra.component || null,
      value: extra.value,
      event: { type: 'manual', ...extra, ts: Date.now() },
    });
  }

  async waitForIdle() {
    while (this.activeRuns > 0) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}
