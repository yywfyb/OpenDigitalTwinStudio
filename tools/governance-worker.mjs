// M3 数据治理 worker：定时跑治理管线（读取 TB 原始遥测 → 规则管线 → 回写 gov_<key> 遥测 → 质量统计）
// 用法：
//   node tools/governance-worker.mjs                 # 常驻循环，默认 3000ms 一轮
//   node tools/governance-worker.mjs --interval 5000 # 自定义间隔
//   node tools/governance-worker.mjs --once          # 只跑一轮，stdout 输出 JSON 摘要（E2E / 定时任务用）
// 说明：规则（data/governance/rules.json）每轮从磁盘读取，Studio 里改规则无需重启 worker。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGovernanceApi } from '../studio/server/governance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const once = args.includes('--once');
const intervalIdx = args.indexOf('--interval');
const intervalMs = Math.max(500, Number(intervalIdx >= 0 ? args[intervalIdx + 1] : 0) || 3000);

const api = createGovernanceApi({ projectDir: ROOT });
let stopping = false;
let timer = null;

function log(line) {
  process.stdout.write(`[${new Date().toISOString()}] ${line}\n`);
}

async function tick(trigger) {
  const run = await api.runOnce({ trigger });
  const brief = `ok=${run.ok} rules=${run.rules} devices=${run.devices} observed=${run.observed} governed=${run.governed} written=${run.written} anomaly=${run.anomaly} deadband=${run.deadband} aligned=${run.aligned} deduped=${run.deduped} ${run.durationMs}ms`;
  if (run.missingRules.length) brief += ` missingRules=[${run.missingRules.join(',')}]`;
  if (run.fetchErrors.length) brief += ` fetchErrors=${JSON.stringify(run.fetchErrors)}`;
  if (run.writeErrors.length) brief += ` writeErrors=${JSON.stringify(run.writeErrors)}`;
  log(brief);
  return run;
}

if (once) {
  try {
    const run = await tick('worker-once');
    process.stdout.write(JSON.stringify(run) + '\n');
    // 不能在这里直接 process.exit()：Windows + Node 24 下 runOnce 的 TB fetch（undici 连接 / DNS 线程池）尚未完全收尾时
    // 强制退出会偶发触发 libuv 断言（Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c），
    // 进程以 0xC0000409 中止；改为设置 exitCode 并让事件循环自然排空退出（stdout 也会完整刷出）
    process.exitCode = run.ok ? 0 : 1;
  } catch (e) {
    process.stderr.write(`[governance-worker] 执行失败：${e && e.stack ? e.stack : e}\n`);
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

  log(`governance worker 启动（间隔 ${intervalMs}ms，规则文件 ${api.paths.RULES_FILE}）`);
  tick('worker-startup').catch((e) => log(`首轮执行失败：${e && e.message ? e.message : e}`)).finally(schedule);
}
