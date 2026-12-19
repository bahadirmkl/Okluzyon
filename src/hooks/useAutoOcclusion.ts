import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_OCCLUSION_WEIGHTS,
  startAutoOcclusion,
  type AutoOcclusionRun,
  type OcclusionWeights,
  type SolverMetrics,
  type SolverStopReason,
} from '../engine/autoOcclusionSolver';
import { roundPose } from '../engine/mandibleTransform';
import type { LoadedModel, MandiblePose } from '../types';

export type AutoAlignStatus = 'idle' | 'running' | 'done' | 'stopped';

export interface AutoOcclusionController {
  status: AutoAlignStatus;
  metrics: SolverMetrics | null;
  progress: number;
  iteration: number;
  controlPointCount: number;
  weights: OcclusionWeights;
  ready: boolean;
  start: () => void;
  stop: () => void;
  perturb: () => void;
  updateWeights: (patch: Partial<OcclusionWeights>) => void;
  resetWeights: () => void;
  resetPose: () => void;
}

interface UseAutoOcclusionParams {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  pose: MandiblePose;
  onPoseChange: (pose: MandiblePose) => void;
}

function randomSigned(span: number): number {
  return (Math.random() * 2 - 1) * span;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function useAutoOcclusion({
  maxilla,
  mandible,
  pose,
  onPoseChange,
}: UseAutoOcclusionParams): AutoOcclusionController {
  const [status, setStatus] = useState<AutoAlignStatus>('idle');
  const [metrics, setMetrics] = useState<SolverMetrics | null>(null);
  const [progress, setProgress] = useState(0);
  const [iteration, setIteration] = useState(0);
  const [controlPointCount, setControlPointCount] = useState(0);
  const [weights, setWeights] = useState<OcclusionWeights>(DEFAULT_OCCLUSION_WEIGHTS);

  const runRef = useRef<AutoOcclusionRun | null>(null);
  const poseRef = useRef(pose);
  const weightsRef = useRef(weights);
  poseRef.current = pose;
  weightsRef.current = weights;

  const stop = useCallback(() => {
    const run = runRef.current;
    runRef.current = null;
    run?.stop();
  }, []);

  const start = useCallback(() => {
    if (!maxilla || !mandible || runRef.current) {
      return;
    }

    setStatus('running');
    setProgress(0);
    setIteration(0);

    const run = startAutoOcclusion({
      maxilla,
      mandible,
      startPose: poseRef.current,
      weights: weightsRef.current,
      onProgress: (next) => {
        setMetrics(next.metrics);
        setProgress(next.progress);
        setIteration(next.iteration);
        poseRef.current = next.pose;
        onPoseChange(next.pose);
      },
      onFinish: (next) => {
        setMetrics(next.metrics);
        setProgress(1);
        setIteration(next.iteration);
        onPoseChange(roundPose(next.pose));
        const reason: SolverStopReason = run.solver.getStopReason();
        setStatus(reason === 'stopped' ? 'stopped' : 'done');
        runRef.current = null;
      },
    });

    runRef.current = run;
    setControlPointCount(run.solver.controlPointCount);
    setMetrics(run.solver.getMetrics());

    if (run.solver.isDone()) {
      // Degenerate case: nothing could be optimised (e.g. empty control set).
      onPoseChange(roundPose(run.solver.getPose()));
      setStatus('done');
      runRef.current = null;
    }
  }, [mandible, maxilla, onPoseChange]);

  const perturb = useCallback(() => {
    stop();
    const next: MandiblePose = {
      x: round(randomSigned(1.3), 2),
      y: round(-0.9 - Math.random() * 1.4, 2),
      z: round(randomSigned(1.1), 2),
      rotX: round(randomSigned(3.5), 1),
      rotY: round(randomSigned(2), 1),
      rotZ: round(randomSigned(3.5), 1),
    };
    setStatus('idle');
    setMetrics(null);
    setProgress(0);
    setIteration(0);
    poseRef.current = next;
    onPoseChange(next);
  }, [onPoseChange, stop]);

  const resetPose = useCallback(() => {
    stop();
    const next: MandiblePose = { x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0 };
    setStatus('idle');
    setMetrics(null);
    setProgress(0);
    setIteration(0);
    poseRef.current = next;
    onPoseChange(next);
  }, [onPoseChange, stop]);

  const updateWeights = useCallback((patch: Partial<OcclusionWeights>) => {
    setWeights((current) => ({ ...current, ...patch }));
  }, []);

  const resetWeights = useCallback(() => {
    setWeights(DEFAULT_OCCLUSION_WEIGHTS);
  }, []);

  // A new case invalidates the previous optimisation.
  useEffect(() => {
    stop();
    setStatus('idle');
    setMetrics(null);
    setProgress(0);
    setIteration(0);
    setControlPointCount(0);
  }, [maxilla, mandible, stop]);

  useEffect(() => stop, [stop]);

  return {
    status,
    metrics,
    progress,
    iteration,
    controlPointCount,
    weights,
    ready: Boolean(maxilla && mandible),
    start,
    stop,
    perturb,
    updateWeights,
    resetWeights,
    resetPose,
  };
}
