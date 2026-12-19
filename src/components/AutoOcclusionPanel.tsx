import type { CSSProperties } from 'react';
import {
  Activity,
  Dices,
  Gauge,
  RotateCcw,
  Settings2,
  Square,
  Wand2,
} from 'lucide-react';
import type { OcclusionWeights } from '../engine/autoOcclusionSolver';
import type { AutoOcclusionController } from '../hooks/useAutoOcclusion';

interface AutoOcclusionPanelProps {
  controller: AutoOcclusionController;
}

const WEIGHT_META: {
  key: keyof OcclusionWeights;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  accent: string;
}[] = [
  {
    key: 'distance',
    label: 'λd · mesafe',
    hint: 'D(T) — yüzey mesafesi',
    min: 0,
    max: 4,
    step: 0.05,
    accent: '#2dd4bf',
  },
  {
    key: 'collision',
    label: 'λc · çakışma',
    hint: 'C(T) — iç içe geçme cezası',
    min: 0,
    max: 40,
    step: 0.5,
    accent: '#ef4444',
  },
  {
    key: 'anatomical',
    label: 'λa · anatomi',
    hint: 'A(T) — kayma / devrilme',
    min: 0,
    max: 2,
    step: 0.05,
    accent: '#38bdf8',
  },
  {
    key: 'support',
    label: 'λk · temas',
    hint: 'S(T) — kaybolan temas desteği',
    min: 0,
    max: 10,
    step: 0.1,
    accent: '#eab308',
  },
];

function formatTerm(value: number): string {
  if (value === 0) {
    return '0.0000';
  }
  if (value < 0.0001) {
    return value.toExponential(1);
  }
  return value.toFixed(4);
}

function formatWeight(value: number): string {
  return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(2);
}

interface WeightSliderProps {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  accent: string;
  disabled: boolean;
  onChange: (value: number) => void;
}

function WeightSlider({
  label,
  hint,
  value,
  min,
  max,
  step,
  accent,
  disabled,
  onChange,
}: WeightSliderProps) {
  const fill = max === min ? 0 : ((value - min) / (max - min)) * 100;
  const style = {
    '--range-fill': `${fill}%`,
    '--range-color': accent,
  } as CSSProperties;

  return (
    <label className={`block ${disabled ? 'opacity-40' : ''}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-medium text-slate-400">{label}</span>
        <span className="font-mono text-[10px] tabular-nums text-slate-300">
          {formatWeight(value)}
        </span>
      </span>
      <input
        type="range"
        className="range-slider mt-1"
        aria-label={hint}
        title={hint}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={style}
        onChange={(event) => onChange(Number.parseFloat(event.target.value))}
      />
    </label>
  );
}

export function AutoOcclusionPanel({ controller }: AutoOcclusionPanelProps) {
  const {
    status,
    metrics,
    progress,
    iteration,
    controlPointCount,
    weights,
    ready,
    start,
    stop,
    perturb,
    updateWeights,
    resetWeights,
    resetPose,
  } = controller;

  const running = status === 'running';
  const hasResult = metrics !== null && (status === 'done' || status === 'stopped');
  const supportPercent = metrics ? Math.round(metrics.support * 100) : 0;
  const baselinePercent = metrics ? Math.round(metrics.supportBaseline * 100) : 0;

  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
          <Wand2 size={11} />
          Otomatik Kapanış
        </div>
        <span className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[8px] tracking-[0.08em] text-slate-500">
          SE(3)
        </span>
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.018] p-3">
        <p className="text-[9px] leading-relaxed text-slate-500">
          Kapanış kaydı olmadan, teması koruyup çakışmayı cezalandırarak en uygun
          statik oklüzyonu arar.
        </p>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={start}
            disabled={!ready || running}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-teal-300/30 bg-gradient-to-br from-teal-400/20 to-teal-400/[0.07] px-2 py-2 text-[10px] font-medium text-teal-50 transition-all hover:border-teal-200/50 hover:from-teal-400/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Wand2 size={12} />
            Otomatik Hizala
          </button>
          <button
            type="button"
            onClick={perturb}
            disabled={!ready}
            title="Çeneyi rastgele kaydır, aç ve eğ"
            className="flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-2 text-[10px] font-medium text-slate-300 transition-colors hover:border-white/20 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Dices size={12} />
            Rastgele Poz
          </button>
        </div>

        {running ? (
          <div className="mt-3">
            <div className="flex items-center justify-between text-[9px] text-slate-500">
              <span className="flex items-center gap-1.5">
                <Activity size={10} className="animate-pulse text-teal-300" />
                İterasyon <span className="font-mono text-slate-300">{iteration}</span>
              </span>
              <span className="font-mono tabular-nums text-slate-400">
                {Math.round(progress * 100)}%
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-400/80 to-teal-200 transition-[width] duration-150"
                style={{ width: `${Math.max(progress * 100, 4)}%` }}
              />
            </div>
            <button
              type="button"
              onClick={stop}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] px-2 py-1.5 text-[10px] text-slate-300 transition-colors hover:border-red-400/30 hover:text-red-200"
            >
              <Square size={10} />
              Durdur
            </button>
          </div>
        ) : null}

        {hasResult ? (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-white/[0.05] bg-white/[0.025] px-2.5 py-2">
            <Gauge
              size={12}
              className={`mt-0.5 shrink-0 ${
                status === 'done' ? 'text-emerald-400' : 'text-amber-300'
              }`}
            />
            <p className="text-[9px] leading-relaxed text-slate-400">
              {status === 'done' ? 'Hizalama tamamlandı' : 'Hizalama durduruldu'} ·{' '}
              <span className="font-mono text-slate-300">{iteration}</span> iterasyon ·{' '}
              <span className="font-mono text-slate-300">
                {controlPointCount.toLocaleString('tr-TR')}
              </span>{' '}
              kontrol noktası
            </p>
          </div>
        ) : null}

        {metrics ? (
          <div className="mt-2.5 rounded-lg border border-white/[0.05] bg-[#040a11]/60 px-2.5 py-2">
            <div className="flex items-baseline justify-between">
              <span className="text-[9px] uppercase tracking-[0.12em] text-slate-500">
                Toplam kayıp
              </span>
              <span className="font-mono text-[13px] tabular-nums text-teal-200">
                {metrics.loss.toFixed(4)}
              </span>
            </div>
            <dl className="mt-2 space-y-1 font-mono text-[9px]">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">D · mesafe</dt>
                <dd className="tabular-nums text-slate-300">{formatTerm(metrics.distance)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">C · çakışma</dt>
                <dd className="tabular-nums text-slate-300">{formatTerm(metrics.collision)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">A · anatomi</dt>
                <dd className="tabular-nums text-slate-300">{formatTerm(metrics.anatomical)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">S · temas</dt>
                <dd className="tabular-nums text-slate-300">
                  {supportPercent}%
                  <span className="text-slate-600"> / {baselinePercent}%</span>
                </dd>
              </div>
            </dl>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-amber-300/80 transition-[width] duration-150"
                style={{ width: `${Math.min(supportPercent, 100)}%` }}
              />
            </div>
          </div>
        ) : null}

        <details className="group mt-3 border-t border-white/[0.05] pt-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between text-[9px] font-medium uppercase tracking-[0.12em] text-slate-500 transition-colors hover:text-slate-300">
            <span className="flex items-center gap-1.5">
              <Settings2 size={10} />
              Formül Parametreleri
            </span>
            <span className="font-mono text-[8px] normal-case tracking-normal text-slate-600 group-open:hidden">
              λ aç
            </span>
          </summary>

          <div className="mt-2.5 space-y-2">
            {WEIGHT_META.map((meta) => (
              <WeightSlider
                key={meta.key}
                label={meta.label}
                hint={meta.hint}
                value={weights[meta.key]}
                min={meta.min}
                max={meta.max}
                step={meta.step}
                accent={meta.accent}
                disabled={running}
                onChange={(value) => updateWeights({ [meta.key]: value })}
              />
            ))}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={resetWeights}
                disabled={running}
                className="flex items-center gap-1 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100 disabled:opacity-40"
              >
                <RotateCcw size={9} />
                Ağırlıkları sıfırla
              </button>
              <button
                type="button"
                onClick={resetPose}
                disabled={running}
                className="flex items-center gap-1 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100 disabled:opacity-40"
              >
                <RotateCcw size={9} />
                Pozu sıfırla
              </button>
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}
