// 遥测演示模型：viewer 的 ?demo=1 与 simulator/simulate.js 共用，保证两路数据一致。
// t 单位为秒；name 仅用于区分同型号设备（取末尾数字做相位偏移）。

const wave = (t, period, amp, phase = 0) => amp * Math.sin(t / period + phase);
const jitter = (amp) => (Math.random() - 0.5) * 2 * amp;
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const phaseOf = (name) => {
  const m = /(\d+)\s*$/.exec(String(name || ''));
  return m ? Number(m[1]) : 0;
};

export function deviceValues(kind, t, name) {
  const p = phaseOf(name);
  switch (kind) {
    case 'motor': {
      const alarm = Math.sin(t / 31) > 0.93;
      return {
        rpm: r1(1450 + wave(t, 7, 120) + jitter(9)),
        temperature: r1(60 + wave(t, 23, 14) + jitter(0.6) + (alarm ? 22 : 0)),
        alarm,
      };
    }
    case 'pump': {
      const alarm = Math.sin(t / 37 + 2) > 0.95;
      return {
        rpm: r1(940 + wave(t, 9, 60, 1) + jitter(7)),
        temperature: r1(48 + wave(t, 19, 8, 2) + (alarm ? 15 : 0)),
        alarm,
      };
    }
    case 'tank':
      return {
        level: r1(55 + wave(t, 41, 30)),
        temperature: r1(24 + wave(t, 29, 4)),
      };

    // ===== 数字水厂 =====
    case 'wp-inlet': {
      const turbidity = r2(18.5 + wave(t, 67, 3) + jitter(0.4));
      return {
        flow: r1(3200 + wave(t, 53, 180) + wave(t, 11, 60) + jitter(25)),
        pressure: r2(0.28 + wave(t, 37, 0.03, 1) + jitter(0.005)),
        turbidity,
        temperature: r1(16.2 + wave(t, 97, 1.8)),
        alarm: turbidity > 21.5,
      };
    }
    case 'wp-floc': {
      const ph = r2(7.25 + wave(t, 71, 0.18, 2) + jitter(0.02));
      return {
        ph,
        turbidity: r2(9.2 + wave(t, 59, 1.4, 1) + jitter(0.15)),
        dosing: r1(28 + wave(t, 43, 3) + jitter(0.4)),
        temperature: r1(16.8 + wave(t, 97, 1.5, 1)),
        alarm: ph < 6.9 || ph > 7.7,
      };
    }
    case 'wp-sediment': {
      const turbidity = r2(2.6 + wave(t, 61, 0.45, 3) + jitter(0.06));
      return {
        turbidity,
        sludge: r1(118 + wave(t, 83, 18, 1) + jitter(2)),
        alarm: turbidity > 3.4,
      };
    }
    case 'wp-filter': {
      const headLoss = r1(15.5 + wave(t, 79, 2.8) + jitter(0.2));
      return {
        turbidity: r2(0.28 + wave(t, 47, 0.05, 2) + jitter(0.01)),
        headLoss,
        flow: r1(3080 + wave(t, 53, 150, 0.6) + jitter(20)),
        alarm: headLoss > 19,
      };
    }
    case 'wp-disinfect': {
      const chlorine = r2(0.86 + wave(t, 57, 0.09, 4) + jitter(0.01));
      return {
        chlorine,
        uv: r1(96.5 + wave(t, 73, 2.2, 1) + jitter(0.2)),
        alarm: chlorine < 0.6 || chlorine > 1.2,
      };
    }
    case 'wp-cleartank': {
      const level = r1(72 + wave(t, 89, 12, 1) + jitter(0.3));
      return {
        level,
        temperature: r1(15.4 + wave(t, 101, 1.2, 2)),
        alarm: level < 40 || level > 92,
      };
    }
    case 'wp-pump': {
      const alarm = Math.sin(t / 41 + p * 2) > 0.96;
      return {
        rpm: r1(1450 + wave(t, 13, 40, p) + jitter(8)),
        temperature: r1(52 + wave(t, 29, 6, p) + jitter(0.4) + (alarm ? 14 : 0)),
        flow: r1(1040 + wave(t, 17, 70, p) + jitter(12)),
        pressure: r2(0.42 + wave(t, 23, 0.03, p) + jitter(0.004)),
        alarm,
      };
    }
    default:
      return { value: r1(Math.random() * 100) };
  }
}

// ?demo=1 本地演示覆盖的设备清单（与 scripts/provision.mjs 的 DEVICES 保持一致）
export const DEMO_DEVICES = [
  { name: 'Motor-01', kind: 'motor' },
  { name: 'Pump-01', kind: 'pump' },
  { name: 'Tank-01', kind: 'tank' },
  { name: 'WP-Inlet', kind: 'wp-inlet' },
  { name: 'WP-Floc', kind: 'wp-floc' },
  { name: 'WP-Sediment', kind: 'wp-sediment' },
  { name: 'WP-Filter', kind: 'wp-filter' },
  { name: 'WP-Disinfect', kind: 'wp-disinfect' },
  { name: 'WP-ClearTank', kind: 'wp-cleartank' },
  { name: 'WP-Pump-1', kind: 'wp-pump' },
  { name: 'WP-Pump-2', kind: 'wp-pump' },
  { name: 'WP-Pump-3', kind: 'wp-pump' },
];

export function demoEntities(t) {
  const out = {};
  for (const d of DEMO_DEVICES) out[d.name] = deviceValues(d.kind, t, d.name);
  return out;
}
