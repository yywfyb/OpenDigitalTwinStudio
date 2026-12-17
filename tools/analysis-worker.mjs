// M4 分析 worker：定时跑分析轮次（只读 TB gov_* 与原始遥测 → 阈值告警状态机 → 关注测点趋势/异常/预测 → 事件钩子）
// 用法：
//   node tools/analysis-worker.mjs                 # 常驻循环，默认 3000ms 一轮
//   node tools/analysis-worker.mjs --interval 5000 # 自定义间隔
//   node tools/analysis-worker.mjs --once          # 只跑一轮，stdout 输出 JSON 摘要（E2E / 定时任务用）
// 说明：配置（data/analysis/{alarm-rules,watches,hooks}.json）每轮从磁盘读取，Studio 里改配置无需重启 worker。
//       建议仅常驻一个 worker（data/analysis 无文件锁）；结果不写回 TB、不修改 data/governance。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnalysisApi } from '../studio/server/analysis.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const once = args.includes('--once');
const intervalIdx = args.indexOf('--interval');
const intervalMs = Math.max(500, Number(intervalIdx >= 0 ? args[intervalIdx + 1] : 0) || 3000);

const api = createAnalysisApi({ projectDir: ROOT });
let stopping = false;
let timer = null;

function log(line) {
  process.stdout.write(`[${new Date().toISOString()}] ${line}\n`);
}

async function tick(trigger) {
  const run = await api.runOnce({ trigger });
  const brief = `ok=${run.ok} watches=${run.watchItems} rules=${run.enabledAlarmRules} points=${run.evaluatedPoints} pending=${run.pending} firing=${run.firing} triggered=${run.triggered} resolved=${run.resolved} active=${run.activeAlarms} hooks=${run.hooksExecuted}${run.hookFailures ? `(fail=${run.hookFailures})` : ''} events=${run.events} ${run.durationMs}ms`;
  let line = brief;
  if (run.missingKeys.length) line += ` missingKeys=${JSON.stringify(run.missingKeys)}`;
  if (run.fetchErrors.length) line += ` fetchErrors=${JSON.stringify(run.fetchErrors)}`;
  log(line);
  return run;
}

if (once) {
  try {
    const run = await tick('worker-once');
    process.stdout.write(JSON.stringify(run) + '\n');
    // 不能在这里直接 process.exit()：Windows + Node 24 下 runOnce 的 TB fetch（undici 连接 / DNS 线程池）尚未完全收尾时
    // 强制退出会偶发触发 libuv 断言（Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c），
    // 进程以 0xC0000409 中止（实测 ~80% 复现）；改为设置 exitCode 并让事件循环自然排空退出（stdout 也会完整刷出）
    process.exitCode = run.ok ? 0 : 1;
  } catch (e) {
    process.stderr.write(`[analysis-worker] 执行失败：${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 2;
  }
} else {
  function schedule() {
    if (stopping) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        await tick('worker');
      } catch (e) {
        log(`执行失败：${e && e.message ? e.message : e}`);
      }
      schedule();
    }, intervalMs);
  }

  function stop(sig) {
    if (stopping) return;
    stopping = true;
    if (timer) clearTimeout(timer);
    log(`收到 ${sig}，worker 退出`);
    process.exitCode = 0; // 同 --once：自然退出，避免强制退出时触发 libuv 断言中止
  }
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  log(`analysis worker 启动（间隔 ${intervalMs}ms，配置目录 ${api.paths.ANALYSIS_DIR}）`);
  tick('worker-startup').catch((e) => log(`首轮执行失败：${e && e.message ? e.message : e}`)).finally(schedule);
}
