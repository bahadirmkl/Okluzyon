import {
  Download,
  Eraser,
  FileJson,
  Layers,
  MapPin,
  Palette,
  RotateCcw,
  Route,
  ScanLine,
  ShieldCheck,
  Target,
  X,
} from 'lucide-react';
import type { ClinicalToolsController } from '../hooks/useClinicalTools';
import type { PinReading } from '../engine/probePins';
import { describePinDistance } from '../engine/probePins';
import type { ProbePin } from '../types';

interface ClinicalToolsPanelProps {
  controller: ClinicalToolsController;
  pins: ProbePin[];
  readings: PinReading[];
  onClearPins: () => void;
  onAddWorstPin: () => void;
}

function Toggle({
  checked,
  label,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full border transition-colors duration-200 ${
        checked ? 'border-emerald-300/40 bg-emerald-400/90' : 'border-white/10 bg-slate-700/70'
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

function ProgressBar({
  label,
  ratio,
  onCancel,
}: {
  label: string;
  ratio: number;
  onCancel: () => void;
}) {
  return (
    <div className="rounded-lg border border-sky-300/20 bg-sky-400/[0.06] px-2 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[8px] text-sky-100/90">{label}</span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="İşlemi iptal et"
          className="flex shrink-0 items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[8px] text-slate-300 transition-colors hover:text-white"
        >
          <X size={8} />
          İptal
        </button>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-sky-400 transition-[width] duration-150"
          style={{ width: `${Math.round(Math.min(Math.max(ratio, 0), 1) * 100)}%` }}
        />
      </div>
    </div>
  );
}

export function ClinicalToolsPanel({
  controller,
  pins,
  readings,
  onClearPins,
  onAddWorstPin,
}: ClinicalToolsPanelProps) {
  const {
    ready,
    deflect,
    setDeflect,
    sweep,
    sweeping,
    runSweep,
    clearSweep,
    grind,
    grinding,
    applyGrind,
    restore,
    canRestore,
    busy,
    progress,
    cancel,
    colorMode,
    setColorMode,
    removalMap,
    removalMax,
    exportMandibleSTL,
    exportMaxillaSTL,
    exportReport,
  } = controller;

  const min = sweep?.minDistance ?? null;

  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
          <ScanLine size={11} />
          Klinik Araçlar
        </div>
        <span className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[8px] tracking-[0.08em] text-slate-500">
          FAZ 5
        </span>
      </div>

      <div className="space-y-2.5 rounded-xl border border-white/[0.06] bg-white/[0.018] p-3">
        <button
          type="button"
          onClick={runSweep}
          disabled={!ready || busy}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-300/25 bg-emerald-400/[0.1] px-2 py-2 text-[10px] font-medium text-emerald-100 transition-colors hover:border-emerald-200/45 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Route size={11} />
          Tüm Yörüngeyi Tara
        </button>

        {sweeping && progress ? (
          <ProgressBar label={progress.label} ratio={progress.ratio} onCancel={cancel} />
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[10px] text-slate-200">
              <ShieldCheck size={10} className="text-emerald-300" />
              Diş Rehberliği
            </p>
            <p className="mt-0.5 text-[8px] leading-relaxed text-slate-500">
              Çakışan istasyonda mandibulayı menteşe etrafında tam temasına kadar açar
            </p>
          </div>
          <Toggle
            checked={deflect}
            label="Diş rehberliği modu"
            disabled={!ready}
            onChange={setDeflect}
          />
        </div>

        {sweep ? (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-white/[0.05] bg-[#040a11]/60 px-2.5 py-2 font-mono text-[9px]">
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">En yakın</dt>
              <dd className={min !== null && min < 0 ? 'text-red-300' : 'text-slate-200'}>
                {(min ?? 0).toFixed(3)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">İstasyon</dt>
              <dd className="text-slate-300">{sweep.stations.length}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Çakışan</dt>
              <dd className="text-red-300/90">{sweep.collisions}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Temas</dt>
              <dd className="text-amber-300/90">{sweep.contacts}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Kaçış</dt>
              <dd className="text-slate-300">{sweep.reliefMaxMm.toFixed(2)} mm</dd>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <dt className="text-slate-500">Sapma</dt>
              <dd className="text-slate-300">{sweep.reliefMaxDeg.toFixed(2)}°</dd>
            </div>
          </dl>
        ) : (
          <p className="text-[8px] leading-relaxed text-slate-600">
            Tarama, seçili hareketi 36 deterministik istasyonda süpürüp her köşenin
            gördüğü en küçük mesafeyi kesin olarak kaydeder.
          </p>
        )}

        {sweep ? (
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[8px] text-slate-600">
              {Math.round(sweep.durationMs)} ms · {sweep.vertexCount.toLocaleString('tr-TR')} köşe
            </span>
            <button
              type="button"
              onClick={clearSweep}
              className="flex shrink-0 items-center gap-1 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100"
            >
              <Eraser size={9} />
              Zarfı temizle
            </button>
          </div>
        ) : null}

        <div className="border-t border-white/[0.05] pt-2.5">
          <button
            type="button"
            onClick={applyGrind}
            disabled={!ready || busy}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300/25 bg-amber-300/[0.1] px-2 py-2 text-[10px] font-medium text-amber-100 transition-colors hover:border-amber-200/45 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Eraser size={11} />
            Erken Temasları Aşındır
          </button>

          {grinding && progress ? (
            <div className="mt-2">
              <ProgressBar label={progress.label} ratio={progress.ratio} onCancel={cancel} />
            </div>
          ) : null}

          {grind ? (
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-white/[0.05] bg-[#040a11]/60 px-2.5 py-2 font-mono text-[9px]">
              <div className="flex items-baseline justify-between gap-1">
                <dt className="text-slate-500">Köşe</dt>
                <dd className="text-slate-300">{grind.affectedVertices}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <dt className="text-slate-500">Maks.</dt>
                <dd className="text-slate-300">{grind.maxDepthMm.toFixed(3)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <dt className="text-slate-500">Tur</dt>
                <dd className="text-slate-300">{grind.iterations}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <dt className="text-slate-500">Kalan</dt>
                <dd
                  className={
                    (grind.residual.minDistance ?? 0) < 0 ? 'text-red-300' : 'text-emerald-300'
                  }
                >
                  {(grind.residual.minDistance ?? 0).toFixed(3)}
                </dd>
              </div>
            </dl>
          ) : null}

          <button
            type="button"
            onClick={restore}
            disabled={!canRestore || busy}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-white/[0.07] px-2 py-1.5 text-[9px] text-slate-400 transition-colors hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw size={9} />
            Aşındırmayı Geri Al
          </button>
        </div>

        <div className="border-t border-white/[0.05] pt-2.5">
          <p className="mb-1.5 flex items-center gap-1.5 text-[9px] font-medium uppercase tracking-[0.12em] text-slate-500">
            <Palette size={10} /> Renk Haritası
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setColorMode('occlusion')}
              aria-pressed={colorMode === 'occlusion'}
              className={`rounded border px-1.5 py-1.5 text-[8px] transition-colors ${
                colorMode === 'occlusion'
                  ? 'border-teal-300/40 bg-teal-400/[0.12] text-teal-100'
                  : 'border-white/[0.07] text-slate-400 hover:border-white/20'
              }`}
            >
              Oklüzyon Mesafesi
            </button>
            <button
              type="button"
              onClick={() => setColorMode('removal')}
              aria-pressed={colorMode === 'removal'}
              disabled={!removalMap}
              className={`rounded border px-1.5 py-1.5 text-[8px] transition-colors disabled:opacity-35 ${
                colorMode === 'removal'
                  ? 'border-fuchsia-300/40 bg-fuchsia-400/[0.12] text-fuchsia-100'
                  : 'border-white/[0.07] text-slate-400 hover:border-white/20'
              }`}
            >
              Aşındırma Haritası
            </button>
          </div>
          {colorMode === 'removal' ? (
            <div className="mt-1.5">
              <div className="flex h-1.5 overflow-hidden rounded-full">
                <span className="flex-1 bg-[#e2e8f0]" />
                <span className="flex-1 bg-[#8b5cf6]" />
                <span className="flex-1 bg-[#a78bfa]" />
                <span className="flex-1 bg-[#eab308]" />
                <span className="flex-1 bg-[#e11d48]" />
              </div>
              <div className="mt-1 flex justify-between font-mono text-[8px] text-slate-600">
                <span>0</span>
                <span>0.25</span>
                <span>0.5 mm</span>
              </div>
              <p className="mt-1 font-mono text-[8px] text-slate-500">
                Maks. aşındırma {removalMax.toFixed(3)} mm
              </p>
            </div>
          ) : null}
        </div>

        <div className="border-t border-white/[0.05] pt-2.5">
          <p className="mb-1.5 flex items-center gap-1.5 text-[9px] font-medium uppercase tracking-[0.12em] text-slate-500">
            <Download size={10} /> Dışa Aktar
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={exportMandibleSTL}
              disabled={!ready}
              className="rounded border border-white/[0.07] px-1.5 py-1.5 text-[8px] text-slate-300 transition-colors hover:border-white/20 disabled:opacity-35"
            >
              Mandibula STL
            </button>
            <button
              type="button"
              onClick={exportMaxillaSTL}
              disabled={!ready}
              className="rounded border border-white/[0.07] px-1.5 py-1.5 text-[8px] text-slate-300 transition-colors hover:border-white/20 disabled:opacity-35"
            >
              Maksilla STL
            </button>
          </div>
          <button
            type="button"
            onClick={exportReport}
            disabled={!ready}
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded border border-white/[0.07] px-1.5 py-1.5 text-[8px] text-slate-300 transition-colors hover:border-white/20 disabled:opacity-35"
          >
            <FileJson size={9} />
            Klinik Rapor (JSON)
          </button>
        </div>

        <div className="border-t border-white/[0.05] pt-2.5">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-[9px] font-medium uppercase tracking-[0.12em] text-slate-500">
              <MapPin size={10} /> Prob Pinleri
            </p>
            <span className="font-mono text-[8px] text-slate-600">{pins.length}/5</span>
          </div>
          <p className="mt-1 text-[8px] leading-relaxed text-slate-600">
            Sahnedeki bir yüzeye tıklayın; pin çeneye bağlanır ve mesafesi canlı güncellenir.
          </p>
          <button
            type="button"
            onClick={onAddWorstPin}
            disabled={!ready}
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded border border-fuchsia-300/25 bg-fuchsia-400/[0.08] px-1.5 py-1.5 text-[8px] text-fuchsia-100 transition-colors hover:border-fuchsia-200/45 disabled:opacity-35"
          >
            <Target size={9} />
            En Derin Temasa Pin At
          </button>
          {pins.length > 0 ? (
            <ul className="mt-1.5 space-y-1">
              {pins.map((pin, index) => {
                const reading = readings.find((entry) => entry.id === pin.id) ?? null;
                const distance = reading ? reading.distance : pin.distance;
                return (
                  <li
                    key={pin.id}
                    className="flex items-center justify-between rounded border border-white/[0.05] bg-black/20 px-2 py-1 font-mono text-[8px]"
                  >
                    <span className="text-slate-400">
                      #{index + 1} {pin.jaw === 'mandible' ? 'ALT' : 'ÜST'}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span
                        className={
                          distance !== null && distance < 0 ? 'text-red-300' : 'text-slate-300'
                        }
                      >
                        {distance === null ? '—' : `${distance.toFixed(3)} mm`}
                      </span>
                      <span className="text-[7px] uppercase tracking-wider text-slate-600">
                        {describePinDistance(distance)}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <button
            type="button"
            onClick={onClearPins}
            disabled={pins.length === 0}
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded border border-white/[0.07] px-1.5 py-1 text-[8px] text-slate-400 transition-colors hover:text-slate-100 disabled:opacity-35"
          >
            <Layers size={9} />
            Pinleri temizle
          </button>
        </div>
      </div>
    </section>
  );
}
