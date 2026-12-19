import { useCallback, useState, type ReactNode } from 'react';
import { Matrix4 } from 'three';
import {
  Check,
  Loader2,
  Maximize2,
  Menu,
  MousePointer2,
  ScanLine,
  Sparkles,
} from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { Viewer3D } from './components/Viewer3D';
import { OcclusionLegend } from './components/OcclusionLegend';
import { createDemoModels } from './engine/demoModels';
import { buildMandibleMatrix } from './engine/mandibleTransform';
import { isSupportedModelFile, loadModelFile } from './engine/modelIO';
import { findWorstContact } from './engine/probePins';
import { useAutoOcclusion } from './hooks/useAutoOcclusion';
import { useArticulator } from './hooks/useArticulator';
import { useClinicalTools } from './hooks/useClinicalTools';
import { usePinReadings } from './hooks/usePinReadings';
import type { OcclusionReport } from './engine/occlusionAnalysis';
import {
  NEUTRAL_POSE,
  type AnalysisStatus,
  type Jaw,
  type JawAppearance,
  type JawAppearanceMap,
  type LoadedModel,
  type MandiblePose,
  type ProbePin,
} from './types';

const INITIAL_APPEARANCE: JawAppearanceMap = {
  maxilla: { visible: true, opacity: 1, wireframe: false },
  mandible: { visible: true, opacity: 1, wireframe: false },
};

interface AnalysisPillProps {
  status: AnalysisStatus;
  modelsReady: boolean;
  heatmapEnabled: boolean;
  report: OcclusionReport | null;
}

function AnalysisPill({
  status,
  modelsReady,
  heatmapEnabled,
  report,
}: AnalysisPillProps) {
  let content: ReactNode;

  if (!modelsReady) {
    content = (
      <>
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400/80" />
        Model bekleniyor
      </>
    );
  } else if (!heatmapEnabled) {
    content = (
      <>
        <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
        Isı haritası kapalı
      </>
    );
  } else if (status === 'running') {
    content = (
      <>
        <Loader2 size={11} className="animate-spin text-teal-300" />
        Hesaplanıyor
      </>
    );
  } else if (status === 'ready' && report) {
    content = (
      <>
        <Check size={11} className="text-emerald-400" />
        Analiz hazır
        <span className="font-mono text-slate-600">{Math.round(report.durationMs)} ms</span>
      </>
    );
  } else {
    content = (
      <>
        <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
        Analiz bekleniyor
      </>
    );
  }

  return (
    <span className="hidden items-center gap-2 rounded-full border border-white/[0.07] bg-[#050c13]/70 px-3 py-1.5 text-[9px] font-medium tracking-wide text-slate-400 backdrop-blur-md sm:flex">
      {content}
    </span>
  );
}

export default function App() {
  const [maxilla, setMaxilla] = useState<LoadedModel | null>(null);
  const [mandible, setMandible] = useState<LoadedModel | null>(null);
  const [appearance, setAppearance] =
    useState<JawAppearanceMap>(INITIAL_APPEARANCE);
  const [pose, setPose] = useState<MandiblePose>({ ...NEUTRAL_POSE });
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [report, setReport] = useState<OcclusionReport | null>(null);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>('idle');
  const [loadingJaw, setLoadingJaw] = useState<Jaw | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pins, setPins] = useState<ProbePin[]>([]);
  const [meshVersion, setMeshVersion] = useState(0);

  const bothLoaded = Boolean(maxilla && mandible);
  const hasAnyModel = Boolean(maxilla || mandible);

  const autoOcclusion = useAutoOcclusion({
    maxilla,
    mandible,
    pose,
    onPoseChange: setPose,
  });

  const articulator = useArticulator({
    maxilla,
    mandible,
    pose,
    onPoseChange: setPose,
  });

  const bumpMesh = useCallback(() => setMeshVersion((version) => version + 1), []);

  const clinicalTools = useClinicalTools({
    maxilla,
    mandible,
    pose,
    articulator,
    occlusion: report,
    pins,
    onMeshChange: bumpMesh,
  });

  const handleAddPin = useCallback((pin: Omit<ProbePin, 'id'>) => {
    setPins((current) => {
      if (current.length >= 5) {
        return current;
      }
      return [...current, { ...pin, id: `pin-${Date.now()}-${current.length}` }];
    });
  }, []);

  const handleClearPins = useCallback(() => setPins([]), []);

  const handleAddWorstPin = useCallback(() => {
    if (!maxilla || !mandible) {
      return;
    }

    const worst = findWorstContact({
      envelope: clinicalTools.sweep?.envelope ?? null,
      geometry: mandible.geometry,
      maxilla: { geometry: maxilla.geometry, matrixWorld: new Matrix4() },
      matrixWorld: buildMandibleMatrix(mandible.geometry, pose),
    });

    if (!worst) {
      return;
    }

    handleAddPin({
      jaw: 'mandible',
      local: worst.local,
      vertexIndex: worst.vertexIndex,
      distance: worst.distance,
    });
  }, [clinicalTools.sweep, handleAddPin, mandible, maxilla, pose]);

  const pinReadings = usePinReadings({ maxilla, mandible, pose, pins, meshVersion });

  const handleReport = useCallback((nextReport: OcclusionReport | null) => {
    setReport(nextReport);
  }, []);

  const handleAnalysisStatus = useCallback((nextStatus: AnalysisStatus) => {
    setAnalysisStatus(nextStatus);
  }, []);

  const handleLoadFile = async (jaw: Jaw, file: File) => {
    if (!isSupportedModelFile(file)) {
      setError('Desteklenmeyen dosya türü. Yalnızca .stl ve .ply yükleyebilirsiniz.');
      return;
    }

    setLoadingJaw(jaw);
    setError(null);

    try {
      const loaded = await loadModelFile(file);

      if (jaw === 'maxilla') {
        maxilla?.geometry.dispose();
        setMaxilla(loaded);
      } else {
        mandible?.geometry.dispose();
        setMandible(loaded);
      }

      setAppearance((current) => ({
        ...current,
        [jaw]: { ...INITIAL_APPEARANCE[jaw] },
      }));
      setPose({ ...NEUTRAL_POSE });
      setReport(null);
      setAnalysisStatus('idle');
      setFitToken((token) => token + 1);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : 'Model yüklenemedi. Dosyayı kontrol edin.',
      );
    } finally {
      setLoadingJaw(null);
    }
  };

  const handleLoadDemo = () => {
    try {
      const demo = createDemoModels();

      maxilla?.geometry.dispose();
      mandible?.geometry.dispose();

      setMaxilla(demo.maxilla);
      setMandible(demo.mandible);
      setAppearance({
        maxilla: { ...INITIAL_APPEARANCE.maxilla },
        mandible: { ...INITIAL_APPEARANCE.mandible },
      });
      setPose({ ...NEUTRAL_POSE });
      setHeatmapEnabled(true);
      setPins([]);
      setReport(null);
      setAnalysisStatus('idle');
      setError(null);
      setFitToken((token) => token + 1);
      setMobileOpen(false);
    } catch {
      setError('Demo modelleri oluşturulamadı.');
    }
  };

  const handleResetCase = () => {
    maxilla?.geometry.dispose();
    mandible?.geometry.dispose();
    setMaxilla(null);
    setMandible(null);
    setPose({ ...NEUTRAL_POSE });
    setReport(null);
    setAnalysisStatus('idle');
    setError(null);
    setFitToken((token) => token + 1);
  };

  const handleRemove = (jaw: Jaw) => {
    if (jaw === 'maxilla') {
      maxilla?.geometry.dispose();
      setMaxilla(null);
    } else {
      mandible?.geometry.dispose();
      setMandible(null);
    }
    setReport(null);
    setAnalysisStatus('idle');
  };

  const handleAppearanceChange = (jaw: Jaw, patch: Partial<JawAppearance>) => {
    setAppearance((current) => ({
      ...current,
      [jaw]: { ...current[jaw], ...patch },
    }));
  };

  const handlePoseChange = (patch: Partial<MandiblePose>) => {
    setPose((current) => ({ ...current, ...patch }));
  };

  const handleResetPose = () => {
    setPose({ ...NEUTRAL_POSE });
  };

  const handleHeatmapChange = (enabled: boolean) => {
    setHeatmapEnabled(enabled);
    if (!enabled) {
      setReport(null);
      setAnalysisStatus('idle');
    }
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#050a10] text-slate-200">
      <Sidebar
        maxilla={maxilla}
        mandible={mandible}
        appearance={appearance}
        pose={pose}
        autoOcclusion={autoOcclusion}
        articulator={articulator}
        clinicalTools={clinicalTools}
        pins={pins}
        readings={pinReadings}
        onClearPins={handleClearPins}
        onAddWorstPin={handleAddWorstPin}
        heatmapEnabled={heatmapEnabled}
        loadingJaw={loadingJaw}
        error={error}
        mobileOpen={mobileOpen}
        onClose={() => setMobileOpen(false)}
        onLoadFile={handleLoadFile}
        onLoadDemo={handleLoadDemo}
        onResetCase={handleResetCase}
        onRemove={handleRemove}
        onAppearanceChange={handleAppearanceChange}
        onPoseChange={handlePoseChange}
        onResetPose={handleResetPose}
        onHeatmapChange={handleHeatmapChange}
        onDismissError={() => setError(null)}
      />

      <main className="relative h-full min-w-0 flex-1 overflow-hidden">
        <div className="viewer-backdrop absolute inset-0" />
        <div className="viewer-grid absolute inset-0 opacity-80" />

        <Viewer3D
          maxilla={maxilla}
          mandible={mandible}
          appearance={appearance}
          pose={pose}
          heatmapEnabled={heatmapEnabled}
          analysisSuspended={autoOcclusion.status === 'running'}
          fitToken={fitToken}
          trail={articulator.trailEnabled ? articulator.trail : null}
          trailVersion={articulator.trailVersion}
          gizmo={articulator.gizmo}
          condylePoints={articulator.condylePoints}
          showCondyleGizmo={articulator.showGizmo}
          sweep={clinicalTools.sweep}
          pins={pins}
          pinReadings={pinReadings}
          colorMode={clinicalTools.colorMode}
          removalMap={clinicalTools.removalMap}
          meshVersion={meshVersion}
          onAddPin={handleAddPin}
          onReport={handleReport}
          onAnalysisStatusChange={handleAnalysisStatus}
        />

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-[#050a10]/85 via-[#050a10]/30 to-transparent" />

        <header className="absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-3 px-4 py-4 sm:px-5">
          <div className="pointer-events-auto flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Kontrol panelini aç"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-white/[0.03] text-slate-400 backdrop-blur-md transition-colors hover:text-slate-100 lg:hidden"
            >
              <Menu size={15} />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-[13px] font-semibold tracking-wide text-slate-100">
                  Oklüzyon Analizi
                </h1>
                <span className="hidden rounded border border-white/[0.06] px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-[0.12em] text-slate-500 md:inline">
                  Faz 4
                </span>
              </div>
              <p className="mt-0.5 truncate text-[9px] uppercase tracking-[0.18em] text-slate-500">
                Maksillomandibular ilişki · mm
              </p>
            </div>
          </div>

          <div className="pointer-events-auto flex shrink-0 items-center gap-2">
            <AnalysisPill
              status={analysisStatus}
              modelsReady={bothLoaded}
              heatmapEnabled={heatmapEnabled}
              report={report}
            />
            <button
              type="button"
              onClick={() => setFitToken((token) => token + 1)}
              disabled={!hasAnyModel}
              title="Görünümü modellere sığdır"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#050c13]/70 px-2.5 text-[10px] text-slate-400 backdrop-blur-md transition-colors hover:border-white/15 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Maximize2 size={12} />
              <span className="hidden sm:inline">Sığdır</span>
            </button>
          </div>
        </header>

        {!hasAnyModel ? (
          <div className="absolute inset-0 z-20 flex items-center justify-center px-6 pb-28 pt-24">
            <div className="animate-rise-in flex max-w-md flex-col items-center text-center">
              <div className="relative mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-teal-300/20 bg-teal-400/[0.06] text-teal-300 shadow-[0_0_60px_-16px_rgba(45,212,191,0.55)]">
                <div className="absolute inset-0 rounded-2xl border border-teal-300/10" />
                <ScanLine size={28} strokeWidth={1.35} />
              </div>
              <h2 className="text-lg font-semibold tracking-tight text-slate-100 sm:text-xl">
                Oklüzyonu üç boyutta okuyun
              </h2>
              <p className="mt-2 max-w-sm text-[12px] leading-relaxed text-slate-400">
                Maksilla ve mandibula taramalarını yükleyin. BVH hızlandırmalı işaretli
                mesafe analizi temas, açıklık ve çakışma bölgelerini anında renklendirir.
              </p>
              <button
                type="button"
                onClick={handleLoadDemo}
                className="group mt-6 flex items-center gap-2.5 rounded-xl border border-teal-300/30 bg-gradient-to-br from-teal-400/20 to-teal-400/[0.07] px-4 py-2.5 text-[11px] font-medium text-teal-50 shadow-[0_10px_40px_-18px_rgba(45,212,191,0.65)] transition-all hover:border-teal-200/50 hover:from-teal-400/25"
              >
                <Sparkles size={14} className="text-teal-300" />
                Demo Modelleri Yükle
              </button>
              <p className="mt-3 text-[9px] uppercase tracking-[0.18em] text-slate-600">
                STL · PLY · milimetre
              </p>
              <p className="mt-2 text-[10px] text-slate-500 lg:hidden">
                Kendi modeliniz için kontrol panelini açın.
              </p>
            </div>
          </div>
        ) : null}

        {hasAnyModel && !bothLoaded ? (
          <div className="pointer-events-none absolute left-1/2 top-[72px] z-20 -translate-x-1/2 rounded-full border border-amber-300/15 bg-amber-300/[0.06] px-3 py-1.5 text-[9px] text-amber-200/80 backdrop-blur-md">
            Analiz için ikinci çeneyi de yükleyin
          </div>
        ) : null}

        <div className="pointer-events-none absolute bottom-[112px] left-5 z-10 hidden items-center gap-2 text-[9px] text-slate-600 xl:flex">
          <MousePointer2 size={10} />
          <span>Sürükle: döndür</span>
          <span className="text-slate-700">·</span>
          <span>Sağ tık: kaydır</span>
          <span className="text-slate-700">·</span>
          <span>Tekerlek: zoom</span>
        </div>

        <OcclusionLegend
          report={report}
          heatmapEnabled={heatmapEnabled}
          status={analysisStatus}
          modelsReady={bothLoaded}
        />
      </main>
    </div>
  );
}
