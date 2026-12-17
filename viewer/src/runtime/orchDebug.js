// Runtime 编排调试面板（?orchdebug=1 开启；生产默认不创建任何 DOM）
// 展示：会话变量、最近触发日志（编排/触发器/耗时/步骤/错误），支持清空。
export function initOrchestrationDebug(engine) {
  if (!engine || typeof document === 'undefined') return null;
  const root = document.createElement('div');
  root.id = 'orchDebug';
  Object.assign(root.style, {
    position: 'fixed', right: '12px', bottom: '12px', width: '360px', maxHeight: '46vh',
    display: 'flex', flexDirection: 'column', zIndex: '60',
    background: 'rgba(8,14,24,.94)', border: '1px solid rgba(88,166,255,.35)',
    borderRadius: '10px', color: '#d7e3f4', font: '12px/1.5 "Microsoft YaHei", system-ui, sans-serif',
    boxShadow: '0 10px 30px rgba(0,0,0,.45)', overflow: 'hidden',
  });
  const head = document.createElement('div');
  Object.assign(head.style, {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px',
    background: 'rgba(20,34,52,.9)', borderBottom: '1px solid rgba(88,166,255,.2)',
  });
  const title = document.createElement('strong');
  title.textContent = '事件编排日志';
  title.style.color = '#9fd8ff';
  const stats = document.createElement('span');
  stats.style.color = '#7c90a6';
  const grow = document.createElement('span');
  grow.style.flex = '1';
  const clearBtn = document.createElement('button');
  clearBtn.textContent = '清空';
  Object.assign(clearBtn.style, {
    background: 'transparent', color: '#9fb3c8', border: '1px solid #264866',
    borderRadius: '6px', padding: '2px 8px', cursor: 'pointer', font: 'inherit',
  });
  clearBtn.addEventListener('click', () => {
    engine.logs.length = 0;
    engine._publishStats();
    render();
  });
  head.append(title, stats, grow, clearBtn);
  const vars = document.createElement('div');
  Object.assign(vars.style, {
    padding: '6px 10px', borderBottom: '1px solid rgba(88,166,255,.12)',
    color: '#8fd0ff', fontFamily: 'Consolas, monospace', fontSize: '11.5px',
    whiteSpace: 'nowrap', overflowX: 'auto',
  });
  const body = document.createElement('div');
  Object.assign(body.style, { overflowY: 'auto', padding: '4px 0', flex: '1' });
  root.append(head, vars, body);

  function rowStyle(ok, skipped) {
    return {
      padding: '4px 10px', borderLeft: `3px solid ${skipped ? '#facc15' : ok ? '#4ade80' : '#ff5d5d'}`,
      display: 'flex', flexDirection: 'column', gap: '1px',
    };
  }
  function render() {
    stats.textContent = `runs ${engine.runCount} · err ${engine.errorCount}`;
    const snap = engine.variables.snapshot();
    vars.textContent = Object.keys(snap).length
      ? Object.entries(snap).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('  ·  ')
      : '（无变量）';
    body.innerHTML = '';
    const logs = engine.logs.slice(-40).reverse();
    if (!logs.length) {
      const empty = document.createElement('div');
      empty.textContent = '等待触发…';
      Object.assign(empty.style, { padding: '10px', color: '#5d6e84' });
      body.appendChild(empty);
      return;
    }
    for (const log of logs) {
      const row = document.createElement('div');
      Object.assign(row, rowStyle(log.ok, log.skipped));
      const line1 = document.createElement('div');
      line1.textContent = `${new Date(log.ts).toLocaleTimeString()} · ${log.orchestration} · ${log.trigger}`;
      line1.style.color = '#cfe3f7';
      const line2 = document.createElement('div');
      const err = (log.errors && log.errors.length) ? ` · ${log.errors[0]}` : (log.error || '');
      line2.textContent = `${log.skipped ? '条件跳过' : log.ok ? 'ok' : '错误'} · ${log.durationMs ?? 0}ms · ${log.steps ?? 0} 步${err ? ' · ' + err : ''}`;
      line2.style.color = log.ok && !log.skipped ? '#7c90a6' : '#ff9d9d';
      row.append(line1, line2);
      body.appendChild(row);
    }
  }
  document.body.appendChild(root);
  engine.onLog = () => render();
  render();
  return root;
}
