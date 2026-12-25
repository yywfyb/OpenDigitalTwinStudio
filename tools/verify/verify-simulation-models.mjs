#!/usr/bin/env node
// 仿真模型扩展纯函数验证（无需 ThingsBoard / 浏览器）：
//   - MODEL_INFO / normalizeConfigDoc 对二阶惯性（secondOrder）、一阶纯滞后（fopdt）、闭环 PID（pid）的配置校验
//   - simulateSecondOrder（欠阻尼超调 / 过阻尼无超调 / 收敛到目标）
//   - simulateFopdt（delayMs 内输出不变、之后按一阶惯性趋近）
//   - simulatePid（设定值跟踪、无静差、输出限幅内）
//   - simulateModel 调度与既有一阶惯性 simulateLag 等价
//   - compareTrajectory 对新模型轨迹的越限判断
// 运行：node tools/verify/verify-simulation-models.mjs
import {
  MODEL_INFO,
  MODEL_DEFAULTS,
  simulateLag,
  simulateSecondOrder,
  simulateFopdt,
  simulatePid,
  simulateModel,
  compareTrajectory,
  normalizeConfigDoc,
} from '../../studio/server/simulation.mjs';

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  · ${detail === undefined ? '' : detail}`);
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

// 1) 模型清单
const kinds = MODEL_INFO.map((m) => m.kind);
check('MODEL_INFO 包含 6 种模型（一阶 3 + 二阶 + 纯滞后 + PID）',
  kinds.length === 6 && ['thermal', 'speed', 'pressure', 'secondOrder', 'fopdt', 'pid'].every((k) => kinds.includes(k)),
  kinds.join(','));
check('新增模型默认参数与描述完备',
  MODEL_DEFAULTS.secondOrder.zeta > 0 && MODEL_DEFAULTS.fopdt.delayMs > 0
  && MODEL_DEFAULTS.pid.kp > 0 && MODEL_DEFAULTS.pid.ki >= 0 && MODEL_DEFAULTS.pid.kd >= 0
  && MODEL_INFO.every((m) => typeof m.description === 'string' && m.description.length > 4),
  JSON.stringify({ secondOrder: MODEL_DEFAULTS.secondOrder, fopdt: MODEL_DEFAULTS.fopdt, pid: MODEL_DEFAULTS.pid }));

// 2) 配置校验
const cfgDoc = {
  schemaVersion: 1,
  scenarios: [{
    id: 'multi-model',
    targets: [
      { id: 't1', device: 'Motor-01', key: 'gov_rpm', model: 'secondOrder', params: { tau: 12, zeta: 0.35, gain: 20, bias: 0, min: 0, max: 3000 } },
      { id: 't2', device: 'Pump-01', key: 'gov_rpm', model: 'fopdt', params: { tau: 8, delayMs: 8000, gain: 20, bias: 0, min: 0, max: 2500 } },
      { id: 't3', device: 'Tank-01', key: 'gov_level', model: 'pid', params: { tau: 10, kp: 2, ki: 0.2, kd: 0.1, gain: 1, bias: 0, min: 0, max: 100 } },
    ],
  }],
};
const okNorm = normalizeConfigDoc(cfgDoc);
check('normalizeConfigDoc 接受 secondOrder / fopdt / pid 目标与参数',
  okNorm.errors.length === 0 && okNorm.scenarios[0].targets.length === 3
  && okNorm.scenarios[0].targets[0].params.zeta === 0.35
  && okNorm.scenarios[0].targets[1].params.delayMs === 8000
  && okNorm.scenarios[0].targets[2].params.kp === 2,
  JSON.stringify(okNorm.errors).slice(0, 200));

const badDoc = JSON.parse(JSON.stringify(cfgDoc));
badDoc.scenarios[0].targets[0].params.zeta = 0.01; // 超下限
badDoc.scenarios[0].targets[1].params.delayMs = -1; // 负值
badDoc.scenarios[0].targets[2].params.kp = 999; // 超上限
badDoc.scenarios[0].targets[2].params.foo = 1; // 未知参数
const badNorm = normalizeConfigDoc(badDoc);
check('normalizeConfigDoc 拒绝越界参数（zeta/delayMs/kp）与未知参数',
  badNorm.errors.some((e) => /zeta/.test(e)) && badNorm.errors.some((e) => /delayMs/.test(e))
  && badNorm.errors.some((e) => /kp/.test(e)) && badNorm.errors.some((e) => /foo/.test(e)),
  JSON.stringify(badNorm.errors).slice(0, 260));
const badModel = normalizeConfigDoc({ scenarios: [{ id: 's', targets: [{ device: 'Motor-01', key: 'gov_rpm', model: 'cfd' }] }] });
check('model 仅允许内置模型列表（cfd 等专业求解器名被拒绝）',
  badModel.errors.some((e) => /model 仅支持/.test(e) && /secondOrder/.test(e) && /pid/.test(e)),
  JSON.stringify(badModel.errors).slice(0, 200));

// 3) 二阶惯性
const soArgs = {
  y0: 0, baseTs: 0, dtMs: 1000, steps: 140, drive: 100,
  params: { tau: 8, zeta: 0.3, gain: 1, bias: 0, min: 0, max: 200 },
};
const so = simulateSecondOrder(soArgs);
const soPeak = Math.max(...so.map((p) => p.v));
check('二阶惯性（zeta=0.3 欠阻尼）：阶跃响应出现超调且 140s 后收敛到目标 100',
  so.length === 141 && soPeak > 105 && Math.abs(so[140].v - 100) < 2,
  JSON.stringify({ peak: Math.round(soPeak * 100) / 100, final: so[140].v }));
const soOver = simulateSecondOrder({ ...soArgs, steps: 200, params: { ...soArgs.params, zeta: 2 } });
const soOverMax = Math.max(...soOver.map((p) => p.v));
check('二阶惯性（zeta=2 过阻尼）：无超调（峰值 ≤ 目标）', soOverMax <= 100 + 1e-6 && soOver[200].v > 95,
  JSON.stringify({ max: Math.round(soOverMax * 100) / 100, final: soOver[200].v }));
const soClamp = simulateSecondOrder({ ...soArgs, steps: 20, params: { ...soArgs.params, max: 50 } });
check('二阶惯性输出夹在 [min, max] 且触界清零同向速度',
  soClamp.every((p) => p.v <= 50 && p.v >= 0) && Math.abs(soClamp[20].v - 50) < 1e-6,
  JSON.stringify({ final: soClamp[20].v }));

// 4) 一阶纯滞后
const fpArgs = {
  y0: 0, baseTs: 0, dtMs: 1000, steps: 40, drive: 100,
  params: { tau: 5, delayMs: 10000, gain: 1, bias: 0, min: 0, max: 100 },
};
const fp = simulateFopdt(fpArgs);
check('一阶纯滞后：delayMs=10000 内输出保持 y0，之后按一阶惯性上升',
  fp.length === 41 && fp.every((p, i) => i <= 10 ? p.v === 0 : true)
  && fp[11].v > 0 && fp[20].v > fp[11].v && fp[40].v > 95,
  JSON.stringify({ at10: fp[10].v, at11: fp[11].v, at20: fp[20].v, at40: fp[40].v }));
const fpNoDelay = simulateFopdt({ ...fpArgs, params: { ...fpArgs.params, delayMs: 0 } });
const lagSame = simulateLag({ ...fpArgs, params: { tau: 5, gain: 1, bias: 0, min: 0, max: 100 } });
check('一阶纯滞后 delayMs=0 与一阶惯性 simulateLag 完全一致',
  fpNoDelay.length === lagSame.length && fpNoDelay.every((p, i) => p.v === lagSame[i].v),
  JSON.stringify({ fp0: fpNoDelay[5].v, lag: lagSame[5].v }));

// 5) 闭环 PID
const pidArgs = {
  y0: 20, baseTs: 0, dtMs: 1000, steps: 80, drive: 80,
  params: { tau: 5, kp: 2, ki: 0.2, kd: 0.1, gain: 1, bias: 0, min: 0, max: 100 },
};
const pid = simulatePid(pidArgs);
const pidFinal = pid[80].v;
check('闭环 PID：设定值 80，80s 后无静差跟踪（|误差| < 1）且输出在限幅内',
  pid.length === 81 && Math.abs(pidFinal - 80) < 1 && pid.every((p) => p.v >= 0 && p.v <= 100),
  JSON.stringify({ final: Math.round(pidFinal * 100) / 100, max: Math.max(...pid.map((p) => p.v)) }));
const pidOff = simulatePid({ ...pidArgs, drive: 0 });
check('闭环 PID：drive=0（设定值 0）时输出衰减到 0',
  pidOff[80].v < 1 && pidOff[80].v >= 0, JSON.stringify({ final: pidOff[80].v }));
const pidSlow = simulatePid({ ...pidArgs, params: { ...pidArgs.params, kp: 1, ki: 0, kd: 0 } });
check('闭环 PID：仅比例（ki=kd=0）时存在静差（理论终值 sp·kp/(1+kp)=40）',
  Math.abs(pidSlow[80].v - 40) < 5, JSON.stringify({ final: Math.round(pidSlow[80].v * 100) / 100 }));

// 6) 调度与既有模型等价
const lagArgs = { y0: 40, baseTs: 0, dtMs: 2000, steps: 30, drive: 55, params: { tau: 10, gain: 20, bias: 0, min: 0, max: 3000 } };
const viaModel = simulateModel('speed', lagArgs);
const direct = simulateLag(lagArgs);
check('simulateModel：一阶模型（thermal/speed/pressure）与 simulateLag 逐点一致',
  viaModel.every((p, i) => p.v === direct[i].v) && simulateModel('unknown', lagArgs)[5].v === direct[5].v,
  JSON.stringify({ v5: direct[5].v }));
check('simulateModel：分派 secondOrder / fopdt / pid',
  simulateModel('secondOrder', soArgs)[10].v === so[10].v
  && simulateModel('fopdt', fpArgs)[11].v === fp[11].v
  && simulateModel('pid', pidArgs)[80].v === pidFinal,
  JSON.stringify({ so10: so[10].v, fp11: fp[11].v, pid80: pidFinal }));

// 7) 比较器对新模型轨迹通用
const baseline = simulateFopdt({ ...fpArgs, drive: 0 });
const cmp = compareTrajectory({ thresholds: [{ op: 'gt', value: 50, level: 'warning', label: '超 50' }] }, baseline, fp, 0, 1000);
check('compareTrajectory：新模型场景轨迹越限识别（阈值 50 首个越限索引 = 14）与基线一致（未越限）',
  cmp.alert === true && cmp.crossings.length === 1 && cmp.crossings[0].index === 14 && cmp.crossings[0].alert === true
  && cmp.baselineCrossed !== true,
  JSON.stringify({ crossings: cmp.crossings, finalScenario: cmp.finalScenario }));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
