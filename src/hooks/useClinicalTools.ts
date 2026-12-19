import { useCallback, useMemo, useRef, useState } from 'react';
import { Matrix4 } from 'three';
import { deriveCondyleGeometry } from '../engine/articulatorKinematics';
import { buildClinicalReport } from '../engine/clinicalReport';
import { buildMandibleMatrix, getGeometryPivot } from '../engine/mandibleTransform';
import { downloadBlob, downloadGeometrySTL } from '../engine/modelIO';
import {
  grindPathAsync,
  restoreGeometry,
  snapshotGeometry,
  type MeshSnapshot,
  type PathGrindProgress,
  type PathGrindReport,
} from '../engine/occlusalAdjustment';
import {
  sweepPathAsync,
  type SweepProgress,
  type SweepResult,
} from '../engine/pathSweep';
import type { OcclusionReport } from '../engine/occlusionAnalysis';
import type { ArticulatorController } from './useArticulator';
import type { LoadedModel, MandiblePose, ProbePin } from '../types';

const IDENTITY = new Matrix4();

/** Which heatmap owns the mandible's vertex colours. */
export type HeatmapMode = 'occlusion' | 'removal';

export interface JobProgress {
  label: string;
  ratio: number;
}

export interface ClinicalToolsController {
  ready: boolean;
  deflect: boolean;
  setDeflect: (enabled: boolean) => void;
  sweep: SweepResult | null;
  sweeping: boolean;
  runSweep: () => void;
  clearSweep: () => void;
  grind: PathGrindReport | null;
  grinding: boolean;
  applyGrind: () => void;
  restore: () => void;
  canRestore: boolean;
  busy: boolean;
  progress: JobProgress | null;
  cancel: () => void;
  colorMode: HeatmapMode;
  setColorMode: (mode: HeatmapMode) => void;
  removalMap: Float32Array | null;
  removalMax: number;
  exportMandibleSTL: () => void;
  exportMaxillaSTL: () => void;
  exportReport: () => void;
}

interface UseClinicalToolsParams {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  pose: MandiblePose;
  articulator: ArticulatorController;
  occlusion: OcclusionReport | null;
  pins: ProbePin[];
  onMeshChange: () => void;
}

export function useClinicalTools({
  maxilla,
  mandible,
  pose,
  articulator,
  occlusion,
  pins,
  onMeshChange,
}: UseClinicalToolsParams): ClinicalToolsController {
  const [deflect, setDeflect] = useState(false);
  const [sweep, setSweep] = useState<SweepResult | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [grind, setGrind] = useState<PathGrindReport | null>(null);
  const [grinding, setGrinding] = useState(false);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [colorMode, setColorMode] = useState<HeatmapMode>('occlusion');
  const [removalMap, setRemovalMap] = useState<Float32Array | null>(null);

  const snapshotRef = useRef<MeshSnapshot | null>(null);
  const sweepRef = useRef<SweepResult | null>(null);
  sweepRef.current = sweep;

  const cancelRef = useRef(false);
  const jobRef = useRef<'sweep' | 'grind' | null>(null);

  const latest = useRef({ maxilla, mandible, pose, occlusion, pins });
  latest.current = { maxilla, mandible, pose, occlusion, pins };

  const paramsRef = useRef(articulator.params);
  paramsRef.current = articulator.params;
  const modeRef = useRef(articulator.mode);
  modeRef.current = articulator.mode;
  const phaseRef = useRef(articulator.t);
  phaseRef.current = articulator.t;

  const ready = Boolean(maxilla && mandible);
  const busy = sweeping || grinding;

  const cancel = useCallback(() => {
    cancelRef.current = true;
  }, []);

  const runSweep = useCallback(() => {
    const { maxilla: upper, mandible: lower } = latest.current;
    if (!upper || !lower || jobRef.current) {
      return;
    }
    const box = lower.geometry.boundingBox;
    if (!box) {
      return;
    }

    const deflection = deflect;
    cancelRef.current = false;
    jobRef.current = 'sweep';
    setSweeping(true);
    setProgress({ label: 'Yörünge taranıyor…', ratio: 0 });

    void (async () => {
      const result = await sweepPathAsync(
        {
          mode: modeRef.current,
          params: paramsRef.current,
          condyles: deriveCondyleGeometry(box),
          pivot: getGeometryPivot(lower.geometry),
          mandible: lower.geometry,
          maxilla: { geometry: upper.geometry, matrixWorld: IDENTITY },
          deflect: deflection,
          stations: 36,
        },
        {
          onProgress: (station: SweepProgress) =>
            setProgress({
              label: `İstasyon ${station.station}/${station.total} (%${Math.round((station.station / station.total) * 100)})`,
              ratio: station.station / station.total,
            }),
          isCancelled: () => cancelRef.current,
        },
      );

      jobRef.current = null;
      setSweeping(false);
      setProgress(null);
      if (result) {
        setSweep(result);
        setColorMode('occlusion');
        onMeshChange();
      }
    })();
  }, [deflect, onMeshChange]);

  const clearSweep = useCallback(() => {
    setSweep(null);
    setColorMode('occlusion');
    onMeshChange();
  }, [onMeshChange]);

  const applyGrind = useCallback(() => {
    const { maxilla: upper, mandible: lower, pose: currentPose } = latest.current;
    if (!upper || !lower || jobRef.current) {
      return;
    }
    const box = lower.geometry.boundingBox;
    if (!box) {
      return;
    }

    if (!snapshotRef.current) {
      snapshotRef.current = snapshotGeometry(lower.geometry);
      setHasSnapshot(true);
    }

    cancelRef.current = false;
    jobRef.current = 'grind';
    setGrinding(true);
    setProgress({ label: 'Aşındırma hazırlanıyor…', ratio: 0 });

    void (async () => {
      const report = await grindPathAsync(
        lower.geometry,
        { geometry: upper.geometry, matrixWorld: IDENTITY },
        {
          sweep: {
            mode: modeRef.current,
            params: paramsRef.current,
            condyles: deriveCondyleGeometry(box),
            pivot: getGeometryPivot(lower.geometry),
            stations: 36,
            deflect: sweepRef.current?.deflect ?? deflect,
          },
          grind: { matrixWorld: buildMandibleMatrix(lower.geometry, currentPose) },
          maxIterations: 4,
        },
        {
          onProgress: (step: PathGrindProgress) =>
            setProgress({
              label:
                step.phase === 'sweep'
                  ? `Tur ${step.iteration}/${step.maxIterations} · istasyon ${step.station}/${step.stations}`
                  : `Tur ${step.iteration}/${step.maxIterations} — kalan ${step.collisions} çakışan`,
              ratio:
                step.phase === 'sweep'
                  ? Math.min(0.98, (step.iteration + step.station / Math.max(step.stations, 1)) / step.maxIterations)
                  : step.iteration / step.maxIterations,
            }),
          isCancelled: () => cancelRef.current,
        },
      );

      jobRef.current = null;
      setGrinding(false);
      setProgress(null);

      if (report) {
        setGrind(report);
        setSweep(report.sweep);
        setRemovalMap(report.removal);
        setColorMode('removal');
        onMeshChange();
      }
    })();
  }, [deflect, onMeshChange]);

  const restore = useCallback(() => {
    if (!snapshotRef.current || !latest.current.mandible) {
      return;
    }
    restoreGeometry(latest.current.mandible.geometry, snapshotRef.current);
    snapshotRef.current = null;
    setHasSnapshot(false);
    setGrind(null);
    setSweep(null);
    setRemovalMap(null);
    setColorMode('occlusion');
    onMeshChange();
  }, [onMeshChange]);

  const exportMandibleSTL = useCallback(() => {
    const { mandible: lower, pose: currentPose } = latest.current;
    if (!lower) {
      return;
    }
    downloadGeometrySTL(
      lower.geometry,
      `${lower.name.replace(/\.(stl|ply)$/i, '')}-hizalanmis.stl`,
      buildMandibleMatrix(lower.geometry, currentPose),
    );
  }, []);

  const exportMaxillaSTL = useCallback(() => {
    const upper = latest.current.maxilla;
    if (!upper) {
      return;
    }
    downloadGeometrySTL(upper.geometry, `${upper.name.replace(/\.(stl|ply)$/i, '')}.stl`);
  }, []);

  const exportReport = useCallback(() => {
    const {
      maxilla: upper,
      mandible: lower,
      pose: currentPose,
      occlusion: currentReport,
      pins: currentPins,
    } = latest.current;
    if (!upper || !lower) {
      return;
    }

    const content = buildClinicalReport({
      maxilla: upper,
      mandible: lower,
      pose: currentPose,
      occlusion: currentReport,
      articulator: {
        mode: modeRef.current,
        params: paramsRef.current,
        t: phaseRef.current,
        telemetry: articulator.telemetry,
      },
      sweep: sweepRef.current,
      grind,
      pins: currentPins,
    });

    downloadBlob('okluzyon-raporu.json', content);
  }, [articulator.telemetry, grind]);

  const removalMax = useMemo(() => {
    if (!removalMap) {
      return 0;
    }
    let max = 0;
    for (let i = 0; i < removalMap.length; i += 1) {
      if (removalMap[i] > max) {
        max = removalMap[i];
      }
    }
    return max;
  }, [removalMap]);

  return useMemo(
    () => ({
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
      canRestore: hasSnapshot,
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
    }),
    [
      applyGrind,
      busy,
      cancel,
      clearSweep,
      colorMode,
      deflect,
      exportMandibleSTL,
      exportMaxillaSTL,
      exportReport,
      grind,
      grinding,
      hasSnapshot,
      progress,
      ready,
      removalMap,
      removalMax,
      restore,
      runSweep,
      sweep,
      sweeping,
    ],
  );
}
