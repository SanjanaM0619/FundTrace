import React from 'react';
import { Lock, RotateCcw, Sliders } from 'lucide-react';
import {
  DEFAULT_DETECTION_CONFIG,
  UNSUPPORTED_FIXED_RULES_INFO
} from '../integration/detectionAdapter.js';

/**
 * Only exposes thresholds actually supported by groupCases(R, cfg) in src/detect.js.
 * Fixed internal constants inside detect.js are honestly shown as non-configurable.
 */
const SUPPORTED_SLIDERS = [
  {
    key: 'hopSpeedMaxMinutes',
    label: 'Case Fast-Hop Window (CONFIG.HOP_FAST_MIN)',
    min: 5,
    max: 120,
    step: 5,
    format: (v) => `${v}m`
  },
  {
    key: 'hopMaxBonus',
    label: 'Case Fast-Hop Score Bonus (CONFIG.HOP_MAX_BONUS)',
    min: 0,
    max: 25,
    step: 1,
    format: (v) => `+${v} pts`
  }
];

export default function ThresholdControls({ config, onChangeConfig, activeFindingsCount, detectionSource }) {
  return (
    <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-semibold text-white">
          <Sliders className="h-3.5 w-3.5 text-cyan-400" />
          Supported Case Scoring Thresholds ({detectionSource})
        </span>
        <div className="flex items-center gap-2">
          <span className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 font-mono text-[11px] text-slate-300">
            Findings: {activeFindingsCount}
          </span>
          <button
            type="button"
            onClick={() => onChangeConfig({ ...DEFAULT_DETECTION_CONFIG })}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {SUPPORTED_SLIDERS.map((s) => {
          const val = config[s.key] ?? DEFAULT_DETECTION_CONFIG[s.key];
          return (
            <div key={s.key} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor={`slider-${s.key}`} className="text-slate-300">{s.label}</label>
                <span className="font-mono font-bold text-cyan-300">{s.format(val)}</span>
              </div>
              <input
                id={`slider-${s.key}`}
                type="range"
                min={s.min}
                max={s.max}
                step={s.step}
                value={val}
                onChange={(e) => onChangeConfig({ [s.key]: Number(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>
          );
        })}
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 text-xs">
        <div className="flex items-center gap-1.5 font-semibold text-slate-300">
          <Lock className="h-3.5 w-3.5 text-amber-400" />
          Fixed Rule Thresholds in `src/detect.js` (Not Configurable via Adapter)
        </div>
        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-400">
          {UNSUPPORTED_FIXED_RULES_INFO.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
