import {
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Eye,
  EyeOff,
  FileUp,
  Info,
  Layers,
  Loader2,
  RotateCcw,
  ScanLine,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AutoOcclusionController } from '../hooks/useAutoOcclusion';
import type { ArticulatorController } from '../hooks/useArticulator';
import type { ClinicalToolsController } from '../hooks/useClinicalTools';
import type { PinReading } from '../engine/probePins';
import type {
  Jaw,
  JawAppearance,
  JawAppearanceMap,
  LoadedModel,
  MandiblePose,
  ProbePin,
} from '../types';
import { AutoOcclusionPanel } from './AutoOcclusionPanel';
import { ArticulatorPanel } from './ArticulatorPanel';
import { ClinicalToolsPanel } from './ClinicalToolsPanel';

const JAW_META: Record<
  Jaw,
  { title: string; name: string; code: string; accent: string }
> = {
  maxilla: {
    title: 'Üst Çene',
    name: 'Maksilla',
    code: 'ÜST',
    accent: '#2dd4bf',
  },
  mandible: {
    title: 'Alt Çene',
    name: 'Mandibula',
    code: 'ALT',
    accent: '#38bdf8',
  },
};

interface SidebarProps {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  appearance: JawAppearanceMap;
  pose: MandiblePose;
  autoOcclusion: AutoOcclusionController;
  articulator: ArticulatorController;
  clinicalTools: ClinicalToolsController;
  pins: ProbePin[];
  readings: PinReading[];
  onClearPins: () => void;
  onAddWorstPin: () => void;
  heatmapEnabled: boolean;
  loadingJaw: Jaw | null;
  error: string | null;
  mobileOpen: boolean;
  onClose: () => void;
  onLoadFile: (jaw: Jaw, file: File) => void;
  onLoadDemo: () => void;
  onResetCase: () => void;
  onRemove: (jaw: Jaw) => void;
  onAppearanceChange: (jaw: Jaw, patch: Partial<JawAppearance>) => void;
  onPoseChange: (patch: Partial<MandiblePose>) => void;
  onResetPose: () => void;
  onHeatmapChange: (enabled: boolean) => void;
  onDismissError: () => void;
}

function formatCount(value: number): string {
  return value.toLocaleString('tr-TR');
}

function formatDimension(value: number): string {
  return value.toFixed(1);
}

interface IconButtonProps {
  label: string;
  children: ReactNode;
  onClick: () => void;
  tone?: 'default' | 'danger';
}

function IconButton({ label, children, onClick, tone = 'default' }: IconButtonProps) {
  const toneClasses =
    tone === 'danger'
      ? 'text-slate-500 hover:bg-red-500/10 hover:text-red-400'
      : 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100';

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${toneClasses}`}
    >
      {children}
    </button>
  );
}

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

function Switch({ checked, onChange, label, disabled = false }: SwitchProps) {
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
          ? 'border-teal-300/40 bg-teal-400/90'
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

interface RangeControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  decimals: number;
  accent: string;
  disabled?: boolean;
  signed?: boolean;
  onChange: (value: number) => void;
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  unit,
  decimals,
  accent,
  disabled = false,
  signed = false,
  onChange,
}: RangeControlProps) {
  const fill = max === min ? 0 : ((value - min) / (max - min)) * 100;
  const display = `${signed && value > 0 ? '+' : ''}${value.toFixed(decimals)}${unit}`;
  const style = {
    '--range-fill': `${fill}%`,
    '--range-color': accent,
  } as CSSProperties;

  return (
    <label className={`block ${disabled ? 'opacity-50' : ''}`}>
      <span className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-400">{label}</span>
        <span className="font-mono text-[10px] tabular-nums text-slate-300">
          {display}
        </span>
      </span>
      <input
        type="range"
        className="range-slider"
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

interface ModelCardProps {
  jaw: Jaw;
  model: LoadedModel | null;
  appearance: JawAppearance;
  loading: boolean;
  onLoadFile: (jaw: Jaw, file: File) => void;
  onRemove: (jaw: Jaw) => void;
  onAppearanceChange: (jaw: Jaw, patch: Partial<JawAppearance>) => void;
}

function ModelCard({
  jaw,
  model,
  appearance,
  loading,
  onLoadFile,
  onRemove,
  onAppearanceChange,
}: ModelCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const meta = JAW_META[jaw];

  const openPicker = () => inputRef.current?.click();

  const handleInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      onLoadFile(jaw, file);
    }
    event.target.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      onLoadFile(jaw, file);
    }
  };

  return (
    <div
      className={`rounded-xl border bg-white/[0.018] transition-colors ${
        dragActive
          ? 'border-teal-300/50 bg-teal-400/[0.06]'
          : 'border-white/[0.06]'
      }`}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".stl,.ply"
        className="hidden"
        onChange={handleInput}
      />

      <div className="flex items-start justify-between gap-2 px-3 pt-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-[9px] font-bold tracking-wider"
            style={{
              color: meta.accent,
              borderColor: `${meta.accent}35`,
              backgroundColor: `${meta.accent}12`,
            }}
          >
            {meta.code}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[12px] font-medium text-slate-100">{meta.name}</p>
            <p className="text-[9px] uppercase tracking-[0.14em] text-slate-500">
              {model ? 'Yüklendi' : 'Model bekleniyor'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-0.5">
          {model ? (
            <>
              <IconButton
                label={appearance.visible ? 'Gizle' : 'Göster'}
                onClick={() =>
                  onAppearanceChange(jaw, { visible: !appearance.visible })
                }
              >
                {appearance.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </IconButton>
              <IconButton label="Modeli kaldır" tone="danger" onClick={() => onRemove(jaw)}>
                <Trash2 size={13} />
              </IconButton>
            </>
          ) : (
            <IconButton label="Dosya seç" onClick={openPicker}>
              <Upload size={14} />
            </IconButton>
          )}
        </div>
      </div>

      {model ? (
        <div className="px-3 pb-3 pt-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-white/[0.04] bg-black/20 px-2.5 py-1.5">
            <p className="min-w-0 flex-1 truncate text-[10px] text-slate-300" title={model.name}>
              {model.name}
            </p>
            {loading ? (
              <Loader2 size={12} className="shrink-0 animate-spin text-teal-300" />
            ) : (
              <button
                type="button"
                onClick={openPicker}
                aria-label="Modeli değiştir"
                title="Modeli değiştir"
                className="shrink-0 rounded p-0.5 text-slate-500 transition-colors hover:text-teal-300"
              >
                <Upload size={11} />
              </button>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[9px] text-slate-500">
            <span className="font-mono text-slate-400">{formatCount(model.vertexCount)}</span>
            vertex
            <span className="h-0.5 w-0.5 rounded-full bg-slate-600" />
            <span className="font-mono text-slate-400">{formatCount(model.triangleCount)}</span>
            üçgen
            {model.source === 'demo' ? (
              <span className="ml-auto rounded border border-teal-400/20 bg-teal-400/[0.07] px-1 py-px text-[8px] uppercase tracking-wider text-teal-300/80">
                demo
              </span>
            ) : null}
          </div>
          <p className="mt-1 font-mono text-[9px] text-slate-600">
            {formatDimension(model.sizeMm[0])} × {formatDimension(model.sizeMm[1])} ×{' '}
            {formatDimension(model.sizeMm[2])} mm
          </p>

          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between text-[10px]">
              <span className="text-slate-400">Opaklık</span>
              <span className="font-mono text-slate-500">
                {Math.round(appearance.opacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="range-slider"
              aria-label={`${meta.name} opaklık`}
              min={0.2}
              max={1}
              step={0.01}
              value={appearance.opacity}
              style={
                {
                  '--range-fill': `${((appearance.opacity - 0.2) / 0.8) * 100}%`,
                  '--range-color': meta.accent,
                } as CSSProperties
              }
              onChange={(event) =>
                onAppearanceChange(jaw, {
                  opacity: Number.parseFloat(event.target.value),
                })
              }
            />
          </div>

          <div className="mt-1.5 flex items-center justify-between">
            <span className="text-[10px] text-slate-400">Tel kafes</span>
            <Switch
              checked={appearance.wireframe}
              label={`${meta.name} tel kafes görünümü`}
              onChange={(next) => onAppearanceChange(jaw, { wireframe: next })}
            />
          </div>
        </div>
      ) : (
        <div
          className={`m-3 mt-2.5 rounded-lg border border-dashed px-3 py-4 transition-colors ${
            dragActive ? 'border-teal-300/50 bg-teal-400/[0.04]' : 'border-white/[0.08]'
          }`}
        >
          {loading ? (
            <div className="flex flex-col items-center gap-2 py-1 text-slate-400">
              <Loader2 size={18} className="animate-spin text-teal-300" />
              <span className="text-[10px]">Model okunuyor…</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={openPicker}
              className="group flex w-full flex-col items-center gap-1.5"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.025] text-slate-500 transition-colors group-hover:border-teal-400/25 group-hover:text-teal-300">
                <FileUp size={15} />
              </span>
              <span className="text-[11px] font-medium text-slate-300 transition-colors group-hover:text-teal-200">
                STL / PLY yükle
              </span>
              <span className="text-[9px] text-slate-600">Sürükle-bırak veya dosya seç</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SectionLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
      {icon}
      {children}
    </div>
  );
}

export function Sidebar({
  maxilla,
  mandible,
  appearance,
  pose,
  autoOcclusion,
  articulator,
  clinicalTools,
  pins,
  readings,
  onClearPins,
  onAddWorstPin,
  heatmapEnabled,
  loadingJaw,
  error,
  mobileOpen,
  onClose,
  onLoadFile,
  onLoadDemo,
  onResetCase,
  onRemove,
  onAppearanceChange,
  onPoseChange,
  onResetPose,
  onHeatmapChange,
  onDismissError,
}: SidebarProps) {
  const hasCase = Boolean(maxilla || mandible);
  const poseDisabled = !mandible;

  return (
    <>
      <div
        className={`fixed inset-0 z-30 bg-[#02060b]/70 backdrop-blur-sm transition-opacity duration-300 lg:hidden ${
          mobileOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex h-full w-[344px] max-w-[88vw] flex-col border-r border-white/[0.06] bg-[#071019] shadow-[20px_0_60px_-30px_rgba(0,0,0,0.9)] transition-transform duration-300 lg:static lg:z-auto lg:max-w-none lg:translate-x-0 lg:shadow-none ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-teal-400/25 bg-teal-400/10 text-teal-300 shadow-[0_0_28px_-8px_rgba(45,212,191,0.65)]">
              <ScanLine size={18} strokeWidth={1.8} />
            </div>
            <div>
              <p className="text-[12px] font-semibold tracking-[0.14em] text-slate-100">
                OCCLUSAL LAB
              </p>
              <p className="text-[9px] uppercase tracking-[0.2em] text-slate-500">
                Dijital Artikülatör
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Paneli kapat"
            className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-white/5 hover:text-slate-200 lg:hidden"
          >
            <X size={16} />
          </button>
        </header>

        <div className="sidebar-scroll flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {error ? (
            <div className="flex items-start gap-2 rounded-xl border border-red-400/20 bg-red-500/[0.07] px-3 py-2.5 text-[10px] leading-relaxed text-red-200">
              <AlertTriangle size={13} className="mt-0.5 shrink-0 text-red-400" />
              <p className="flex-1">{error}</p>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Hatayı kapat"
                className="shrink-0 text-red-300/60 hover:text-red-200"
              >
                <X size={12} />
              </button>
            </div>
          ) : null}

          <section>
            <div className="flex items-center justify-between">
              <SectionLabel icon={<Layers size={11} />}>Vaka</SectionLabel>
              <span className="mb-2.5 rounded border border-white/[0.06] px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-[0.12em] text-slate-600">
                Faz 4 · Klinik
              </span>
            </div>

            <button
              type="button"
              onClick={onLoadDemo}
              className="group relative w-full overflow-hidden rounded-xl border border-teal-400/25 bg-gradient-to-br from-teal-400/[0.13] via-teal-400/[0.045] to-transparent px-3 py-2.5 text-left transition-all hover:border-teal-300/45 hover:from-teal-400/[0.18]"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-teal-300/20 bg-teal-300/10 text-teal-300">
                  <Sparkles size={14} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[11px] font-medium text-teal-50">
                    Demo Modelleri Yükle
                  </span>
                  <span className="block text-[9px] text-teal-200/45">
                    Yüksek poligonlu test yüzeyleri
                  </span>
                </span>
                <ArrowRight
                  size={13}
                  className="ml-auto shrink-0 text-teal-300/50 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-300"
                />
              </div>
            </button>

            <button
              type="button"
              onClick={onResetCase}
              disabled={!hasCase}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.05] px-2 py-1.5 text-[10px] text-slate-500 transition-colors hover:border-white/10 hover:text-slate-300 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <RotateCcw size={11} />
              Vakayı temizle
            </button>
          </section>

          <section>
            <div className="flex items-center justify-between">
              <SectionLabel icon={<Upload size={11} />}>Modeller</SectionLabel>
              <span className="mb-2.5 font-mono text-[8px] uppercase tracking-[0.12em] text-slate-600">
                STL · PLY · mm
              </span>
            </div>
            <div className="space-y-2">
              <ModelCard
                jaw="maxilla"
                model={maxilla}
                appearance={appearance.maxilla}
                loading={loadingJaw === 'maxilla'}
                onLoadFile={onLoadFile}
                onRemove={onRemove}
                onAppearanceChange={onAppearanceChange}
              />
              <ModelCard
                jaw="mandible"
                model={mandible}
                appearance={appearance.mandible}
                loading={loadingJaw === 'mandible'}
                onLoadFile={onLoadFile}
                onRemove={onRemove}
                onAppearanceChange={onAppearanceChange}
              />
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between">
              <SectionLabel icon={<Activity size={11} />}>Mandibula Hareketi</SectionLabel>
              <button
                type="button"
                onClick={onResetPose}
                disabled={poseDisabled}
                aria-label="Hareketi sıfırla"
                title="Hareketi sıfırla"
                className="mb-2.5 flex h-5 w-5 items-center justify-center rounded text-slate-500 transition-colors hover:bg-white/[0.06] hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-30"
              >
                <RotateCcw size={11} />
              </button>
            </div>

            <div className="rounded-xl border border-white/[0.06] bg-white/[0.018] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[9px] font-medium uppercase tracking-[0.14em] text-slate-500">
                  Öteleme <span className="text-slate-600">/ mm</span>
                </span>
                <span className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[8px] text-slate-500">
                  X · Y · Z
                </span>
              </div>

              <div className="space-y-2">
                <RangeControl
                  label="X ekseni"
                  value={pose.x}
                  min={-10}
                  max={10}
                  step={0.01}
                  unit=" mm"
                  decimals={2}
                  accent="#2dd4bf"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ x: value })}
                />
                <RangeControl
                  label="Y · kapanış"
                  value={pose.y}
                  min={-10}
                  max={10}
                  step={0.01}
                  unit=" mm"
                  decimals={2}
                  accent="#2dd4bf"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ y: value })}
                />
                <RangeControl
                  label="Z ekseni"
                  value={pose.z}
                  min={-10}
                  max={10}
                  step={0.01}
                  unit=" mm"
                  decimals={2}
                  accent="#2dd4bf"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ z: value })}
                />
              </div>

              <div className="my-3 h-px bg-white/[0.05]" />

              <div className="mb-2 flex items-center justify-between">
                <span className="text-[9px] font-medium uppercase tracking-[0.14em] text-slate-500">
                  Rotasyon <span className="text-slate-600">/ °</span>
                </span>
                <span className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[8px] text-slate-500">
                  X · Y · Z
                </span>
              </div>

              <div className="space-y-2">
                <RangeControl
                  label="Rotasyon X"
                  value={pose.rotX}
                  min={-20}
                  max={20}
                  step={0.1}
                  unit="°"
                  decimals={1}
                  accent="#38bdf8"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ rotX: value })}
                />
                <RangeControl
                  label="Rotasyon Y"
                  value={pose.rotY}
                  min={-20}
                  max={20}
                  step={0.1}
                  unit="°"
                  decimals={1}
                  accent="#38bdf8"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ rotY: value })}
                />
                <RangeControl
                  label="Rotasyon Z"
                  value={pose.rotZ}
                  min={-20}
                  max={20}
                  step={0.1}
                  unit="°"
                  decimals={1}
                  accent="#38bdf8"
                  signed
                  disabled={poseDisabled}
                  onChange={(value) => onPoseChange({ rotZ: value })}
                />
              </div>

              <p className="mt-3 flex items-start gap-1.5 text-[9px] leading-relaxed text-slate-500">
                <Info size={10} className="mt-0.5 shrink-0" />
                {poseDisabled
                  ? 'Hareket kontrolleri mandibula yüklendiğinde etkinleşir.'
                  : 'Dönüşüm mandibulanın kendi merkezine göre uygulanır. Y ekseni kapanış yönüdür.'}
              </p>
            </div>
          </section>

          <ArticulatorPanel controller={articulator} />

          <ClinicalToolsPanel
            controller={clinicalTools}
            pins={pins}
            readings={readings}
            onClearPins={onClearPins}
            onAddWorstPin={onAddWorstPin}
          />

          <AutoOcclusionPanel controller={autoOcclusion} />

          <section>
            <SectionLabel icon={<Activity size={11} />}>Oklüzyon</SectionLabel>
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.018] p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-teal-300/15 bg-teal-300/[0.07] text-teal-300/90">
                    <Activity size={13} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-slate-100">Isı haritası</p>
                    <p className="mt-0.5 text-[9px] leading-relaxed text-slate-500">
                      BVH tabanlı işaretli mesafe
                    </p>
                  </div>
                </div>
                <Switch
                  checked={heatmapEnabled}
                  label="Oklüzal ısı haritası"
                  onChange={onHeatmapChange}
                />
              </div>

              <div className={`transition-opacity ${heatmapEnabled ? 'opacity-100' : 'opacity-35'}`}>
                <div className="mt-3 flex h-1.5 overflow-hidden rounded-full">
                  <span className="flex-[0.9] bg-[#ef4444]" />
                  <span className="flex-[1.1] bg-[#f97316]" />
                  <span className="flex-[1.5] bg-[#eab308]" />
                  <span className="flex-[2] bg-[#38bdf8]" />
                  <span className="flex-[2.5] bg-[#e2e8f0]" />
                </div>
                <div className="mt-1.5 flex justify-between font-mono text-[8px] text-slate-600">
                  <span>&lt; 0</span>
                  <span>0.10</span>
                  <span>0.25</span>
                  <span>0.50</span>
                  <span>mm</span>
                </div>
              </div>
            </div>
          </section>
        </div>

        <footer className="shrink-0 border-t border-white/[0.06] px-4 py-3">
          <p className="flex items-start gap-1.5 text-[9px] leading-relaxed text-slate-600">
            <Info size={10} className="mt-0.5 shrink-0" />
            Ölçüler milimetredir. Isı haritası 2 mm arama yarıçapında hesaplanır; yüzey
            normalleri dışa dönük olmalıdır.
          </p>
        </footer>
      </aside>
    </>
  );
}
