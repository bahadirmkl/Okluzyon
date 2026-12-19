import type { CSSProperties } from 'react';
import {
  Activity,
  Gauge,
  Pause,
  Play,
  RotateCcw,
  Route,
  Settings2,
} from 'lucide-react';
import { MOTION_MODES, type ArticulatorParams } from '../engine/articulatorKinematics';
import type { ArticulatorController, PlaybackSpeed } from '../hooks/useArticulator';

interface ArticulatorPanelProps {
  controller: ArticulatorController;
}

interface ToggleProps {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

function Toggle({ checked, label, disabled = false, onChange }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full border transition-colors duration-200 ${
        checked
          ? 'border-sky-300/40 bg-sky-400/90'
          : 'border-white/10 bg-slate-700/70'
      } ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
    >
      <span
        className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

interface SettingSliderProps {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  decimals: number;
  accent: string;
  disabled: boolean;
  onChange: (value: number) => void;
}

function SettingSlider({
  label,
  hint,
  value,
  min,
  max,
  step,
  unit,
  decimals,
  accent,
  disabled,
  onChange,
}: SettingSliderProps) {
  const fill = max === min ? 0 : ((value - min) / (max - min)) * 100;
  const style = {
    '--range-fill': `${fill}%`,
    '--range-color': accent,
  } as CSSProperties;

  return (
    <label className={`block ${disabled ? 'opacity-40' : ''}`} title={hint}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-medium text-slate-400">{label}</span>
        <span className="font-mono text-[10px] tabular-nums text-slate-300">
          {value.toFixed(decimals)}
          {unit}
        </span>
      </span>
      <input
        type="range"
        className="range-slider mt-1"
        aria-label={label}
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

const SPEEDS: PlaybackSpeed[] = [0.5, 1, 2];

export function ArticulatorPanel({ controller }: ArticulatorPanelProps) {
  const {
    ready,
    mode,
    setMode,
    playing,
    togglePlay,
    speed,
    setSpeed,
    t,
    setT,
    params,
    updateParams,
    resetParams,
    telemetry,
    showGizmo,
    toggleGizmo,
    trailEnabled,
    setTrailEnabled,
    trailStats,
    resetTrail,
  } = controller;

  const activeMode = MOTION_MODES.find((entry) => entry.id === mode) ?? MOTION_MODES[0];
  const fill = { '--range-fill': `${t * 100}%`, '--range-color': '#38bdf8' } as CSSProperties;
  const trailMin = trailStats?.minDistance ?? null;
  const hasTrail = Boolean(trailStats && trailStats.stations > 0);

  const settings: {
    key: keyof ArticulatorParams;
    label: string;
    hint: string;
    min: number;
    max: number;
    step: number;
    unit: string;
    decimals: number;
    accent: string;
  }[] = [
    {
      key: 'condylarGuidance',
      label: 'Kondil yolu eğimi',
      hint: 'Sagittal kondil rehberlik açısı',
      min: 15,
      max: 50,
      step: 1,
      unit: '°',
      decimals: 0,
      accent: '#2dd4bf',
    },
    {
      key: 'bennett',
      label: 'Bennett açısı',
      hint: 'Dengeleyen kondilin medial kayma açısı',
      min: 5,
      max: 30,
      step: 1,
      unit: '°',
      decimals: 0,
      accent: '#38bdf8',
    },
    {
      key: 'incisalGuidance',
      label: 'Kesici rehberliği',
      hint: 'Anterior rehberlik açısı',
      min: 0,
      max: 60,
      step: 1,
      unit: '°',
      decimals: 0,
      accent: '#eab308',
    },
    {
      key: 'excursion',
      label: 'Maks. gezinme',
      hint: 'Protrüzyon / lateral gezinme mesafesi',
      min: 1,
      max: 10,
      step: 0.5,
      unit: ' mm',
      decimals: 1,
      accent: '#f97316',
    },
    {
      key: 'maxOpening',
      label: 'Maks. açılma',
      hint: 'Menteşe rotasyonu üst sınırı',
      min: 5,
      max: 25,
      step: 1,
      unit: '°',
      decimals: 0,
      accent: '#a78bfa',
    },
  ];

  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
          <Route size={11} />
          Dijital Artikülatör
        </div>
        <span className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[8px] tracking-[0.08em] text-slate-500">
          TME
        </span>
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.018] p-3">
        <p className="text-[9px] leading-relaxed text-slate-500">
          Hareket, interkondiler menteşe ekseni, kondil yolu eğimi ve Bennett açısı
          üzerinden üretilir.
        </p>

        <div className="mt-3 grid grid-cols-2 gap-1.5">
          {MOTION_MODES.map((entry) => {
            const active = entry.id === mode;
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => setMode(entry.id)}
                disabled={!ready}
                title={entry.hint}
                className={`rounded-lg border px-1.5 py-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? 'border-sky-300/40 bg-sky-400/[0.14] text-sky-100'
                    : 'border-white/[0.07] bg-white/[0.02] text-slate-400 hover:border-white/20 hover:text-slate-200'
                } ${entry.id === 'chewing' ? 'col-span-2' : ''}`}
              >
                {entry.short}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            disabled={!ready}
            aria-label={playing ? 'Duraklat' : 'Oynat'}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-sky-300/30 bg-sky-400/[0.12] text-sky-100 transition-colors hover:border-sky-200/50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <div className="flex flex-1 items-center gap-1 rounded-lg border border-white/[0.07] bg-white/[0.02] p-0.5">
            {SPEEDS.map((entry) => (
              <button
                key={entry}
                type="button"
                onClick={() => setSpeed(entry)}
                aria-pressed={speed === entry}
                className={`flex-1 rounded px-1 py-1 font-mono text-[9px] transition-colors ${
                  speed === entry
                    ? 'bg-white/[0.08] text-slate-100'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {entry}×
              </button>
            ))}
          </div>
          <span className="shrink-0 font-mono text-[9px] tabular-nums text-slate-500">
            {Math.round(t * 100)}%
          </span>
        </div>

        <input
          type="range"
          className="range-slider mt-2.5"
          aria-label="Hareket fazı"
          min={0}
          max={1}
          step={0.005}
          value={t}
          disabled={!ready}
          style={fill}
          onChange={(event) => setT(Number.parseFloat(event.target.value))}
        />

        <p className="mt-1.5 flex items-center justify-between text-[8px] text-slate-600">
          <span>{activeMode.label}</span>
          <span className="truncate pl-2 text-slate-700">{activeMode.hint}</span>
        </p>

        {telemetry ? (
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border border-white/[0.05] bg-[#040a11]/60 px-2.5 py-2 font-mono text-[9px]">
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Açılma</dt>
              <dd className="tabular-nums text-slate-300">
                {telemetry.openingDeg.toFixed(1)}°
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Kesici ↓</dt>
              <dd className="tabular-nums text-slate-300">
                {telemetry.incisalDropMm.toFixed(2)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Protrüzyon</dt>
              <dd className="tabular-nums text-slate-300">
                {telemetry.protrusionMm.toFixed(2)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Lateral</dt>
              <dd className="tabular-nums text-slate-300">
                {telemetry.lateralMm > 0 ? '+' : ''}
                {telemetry.lateralMm.toFixed(2)}
              </dd>
            </div>
          </dl>
        ) : null}

        <div className="mt-3 border-t border-white/[0.05] pt-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-amber-300/20 bg-amber-300/[0.07] text-amber-300/90">
                <Activity size={11} />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-medium text-slate-200">
                  Kümülatif Hareket İzi
                </p>
                <p className="mt-0.5 text-[8px] leading-relaxed text-slate-500">
                  Yol boyunca her köşenin gördüğü en küçük mesafe kalıcı işaretlenir
                </p>
              </div>
            </div>
            <Toggle
              checked={trailEnabled}
              label="Kümülatif hareket izi"
              disabled={!ready}
              onChange={setTrailEnabled}
            />
          </div>

          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="flex items-center gap-1 font-mono text-[9px] text-slate-500">
              <Gauge
                size={10}
                className={trailMin !== null && trailMin < 0 ? 'text-red-400' : 'text-slate-500'}
              />
              {hasTrail ? (
                <>
                  <span
                    className={`tabular-nums ${
                      trailMin !== null && trailMin < 0 ? 'text-red-300' : 'text-slate-300'
                    }`}
                  >
                    {trailMin?.toFixed(3)}
                  </span>
                  mm ·{' '}
                  <span className="text-red-300/90">{trailStats?.collisions}</span> çakışan ·{' '}
                  <span className="text-amber-300/90">{trailStats?.contacts}</span> temas ·{' '}
                  {trailStats?.stations} istasyon
                </>
              ) : (
                'Henüz istasyon kaydedilmedi'
              )}
            </p>
            <button
              type="button"
              onClick={resetTrail}
              disabled={!hasTrail}
              className="flex shrink-0 items-center gap-1 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100 disabled:opacity-40"
            >
              <RotateCcw size={9} />
              İzi sıfırla
            </button>
          </div>
        </div>

        <details className="group mt-3 border-t border-white/[0.05] pt-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between text-[9px] font-medium uppercase tracking-[0.12em] text-slate-500 transition-colors hover:text-slate-300">
            <span className="flex items-center gap-1.5">
              <Settings2 size={10} />
              Artikülatör Ayarları
            </span>
            <span className="font-mono text-[8px] normal-case tracking-normal text-slate-600 group-open:hidden">
              aç
            </span>
          </summary>

          <div className="mt-2.5 space-y-2">
            {settings.map((setting) => (
              <SettingSlider
                key={setting.key}
                label={setting.label}
                hint={setting.hint}
                value={params[setting.key]}
                min={setting.min}
                max={setting.max}
                step={setting.step}
                unit={setting.unit}
                decimals={setting.decimals}
                accent={setting.accent}
                disabled={!ready}
                onChange={(value) => updateParams({ [setting.key]: value })}
              />
            ))}

            <div className="flex items-center justify-between border-t border-white/[0.05] pt-2">
              <span className="text-[10px] text-slate-400">Kondil ekseni çizgisi</span>
              <Toggle
                checked={showGizmo}
                label="Kondil yardımcı çizgisi"
                onChange={() => toggleGizmo()}
              />
            </div>

            <button
              type="button"
              onClick={resetParams}
              className="flex items-center gap-1 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100"
            >
              <RotateCcw size={9} />
              Ayarları sıfırla
            </button>
          </div>
        </details>
      </div>
    </section>
  );
}
