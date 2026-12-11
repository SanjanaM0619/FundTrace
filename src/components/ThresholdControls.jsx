import React from 'react';
import { RotateCcw, Sliders } from 'lucide-react';
import { DEFAULT_DETECTION_CONFIG } from '../integration/detectionAdapter.js';

const SLIDERS = [
  { key: 'structuringAmountMax', label: 'Structuring Max', min: 20000, max: 100000, step: 5000, format: (v) => `₹${Number(v).toLocaleString('en-IN')}` },
  { key: 'passThroughRatioMin', label: 'Pass-Through Min', min: 0.5, max: 1.0, step: 0.05, format: (v) => `${Math.round(Number(v) * 100)}%` },
  { key: 'hopSpeedMaxMinutes', label: 'Hop Speed Window', min: 2, max: 60, step: 1, format: (v) => `${v}m` },
  { key: 'dormantSpikeMinAmount', label: 'Dormant Spike Min', min: 20000, max: 120000, step: 5000, format: (v) => `₹${Number(v).toLocaleString('en-IN')}` },
  { key: 'kycMismatchMinAmount', label: 'KYC Mismatch Min', min: 10000, max: 100000, step: 5000, format: (v) => `₹${Number(v).toLocaleString('en-IN')}` },
  { key: 'cycleLoopSensitivity', label: 'Cycle Sensitivity', min: 0.2, max: 1.0, step: 0.05, format: (v) => Number(v).toFixed(2) }
];

export default function ThresholdControls({ config, onChangeConfig, activeFindingsCount, detectionSource }) {
  return (
    <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-semibold text-white">
          <Sliders className="h-3.5 w-3.5 text-cyan-400" />
          Detection Thresholds ({detectionSource})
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SLIDERS.map((s) => {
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
    </div>
  );
}
