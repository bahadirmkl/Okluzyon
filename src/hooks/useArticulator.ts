import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Matrix4, Vector3 } from 'three';
import {
  DEFAULT_ARTICULATOR_PARAMS,
  condylarPaths,
  condylePositions,
  deriveCondyleGeometry,
  motionTelemetry,
  poseAt,
  type ArticulatorParams,
  type CondyleGeometry,
  type MotionMode,
  type MotionTelemetry,
} from '../engine/articulatorKinematics';
import { MotionTrail, type TrailStats } from '../engine/motionTrail';
import { buildMandibleMatrix, getGeometryPivot } from '../engine/mandibleTransform';
import type { LoadedModel, MandiblePose } from '../types';

export type PlaybackSpeed = 0.5 | 1 | 2;

/** One full cycle at 1× speed, in milliseconds. */
const CYCLE_MS = 2600;

/** Minimum time between two trail captures, so playback stays interactive. */
const TRAIL_CAPTURE_MS = 70;

const IDENTITY = new Matrix4();

export interface ArticulatorGizmo {
  hinge: [Vector3, Vector3];
  rightPath: Vector3[];
  leftPath: Vector3[];
}

export interface ArticulatorController {
  ready: boolean;
  mode: MotionMode;
  setMode: (mode: MotionMode) => void;
  playing: boolean;
  togglePlay: () => void;
  speed: PlaybackSpeed;
  setSpeed: (speed: PlaybackSpeed) => void;
  t: number;
  setT: (t: number) => void;
  params: ArticulatorParams;
  updateParams: (patch: Partial<ArticulatorParams>) => void;
  resetParams: () => void;
  telemetry: MotionTelemetry | null;
  gizmo: ArticulatorGizmo | null;
  condylePoints: [Vector3, Vector3] | null;
  showGizmo: boolean;
  toggleGizmo: () => void;
  trailEnabled: boolean;
  setTrailEnabled: (enabled: boolean) => void;
  trail: MotionTrail | null;
  trailStats: TrailStats | null;
  trailVersion: number;
  resetTrail: () => void;
  reset: () => void;
}

interface UseArticulatorParams {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  pose: MandiblePose;
  onPoseChange: (pose: MandiblePose) => void;
}

export function useArticulator({
  maxilla,
  mandible,
  pose,
  onPoseChange,
}: UseArticulatorParams): ArticulatorController {
  const [mode, setModeState] = useState<MotionMode>('open');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [t, setT] = useState(0);
  const [params, setParams] = useState<ArticulatorParams>(DEFAULT_ARTICULATOR_PARAMS);
  const [showGizmo, setShowGizmo] = useState(false);
  const [trailEnabled, setTrailEnabledState] = useState(false);
  const [trailStats, setTrailStats] = useState<TrailStats | null>(null);
  const [trailVersion, setTrailVersion] = useState(0);

  const ready = Boolean(maxilla && mandible);

  const pivot = useMemo(
    () => (mandible ? getGeometryPivot(mandible.geometry) : new Vector3()),
    [mandible],
  );

  const condyles = useMemo<CondyleGeometry | null>(() => {
    const box = mandible?.geometry.boundingBox;
    if (!box) {
      return null;
    }
    return deriveCondyleGeometry(box);
  }, [mandible]);

  const poseRef = useRef(pose);
  poseRef.current = pose;

  const mandibleRef = useRef(mandible);
  mandibleRef.current = mandible;

  const trailRef = useRef<MotionTrail | null>(null);
  const lastCaptureRef = useRef(0);

  // --- playback ------------------------------------------------------------
  useEffect(() => {
    if (!playing) {
      return;
    }

    let frame = 0;
    let timer = 0;
    let last = performance.now();
    let stopped = false;

    const advance = () => {
      const now = performance.now();
      const delta = now - last;
      // Frames are throttled in background tabs; never jump more than 120 ms.
      if (delta < 16) {
        return;
      }
      last = now;
      setT((previous) => (previous + Math.min(delta, 120) / (CYCLE_MS / speed)) % 1);
    };

    // requestAnimationFrame for smooth playback, plus a slow timer fallback for
    // tabs that are not being painted at all.
    const schedule = () => {
      frame = requestAnimationFrame(() => {
        window.clearTimeout(timer);
        run();
      });
      timer = window.setTimeout(() => {
        cancelAnimationFrame(frame);
        run();
      }, 90);
    };

    const run = () => {
      if (stopped) {
        return;
      }
      advance();
      schedule();
    };

    run();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [playing, speed]);

  // --- drive the mandible pose ---------------------------------------------
  useEffect(() => {
    if (!condyles) {
      return;
    }
    onPoseChange(poseAt(mode, t, params, condyles, pivot));
  }, [condyles, mode, onPoseChange, params, pivot, t]);

  // --- cumulative trail ----------------------------------------------------
  const buildTrail = useCallback(() => {
    if (!maxilla || !mandible) {
      trailRef.current = null;
      setTrailStats(null);
      setTrailVersion((version) => version + 1);
      return;
    }

    trailRef.current = new MotionTrail(
      { geometry: maxilla.geometry, matrixWorld: IDENTITY },
      mandible.geometry,
    );
    setTrailStats(trailRef.current.getStats());
    setTrailVersion((version) => version + 1);
  }, [mandible, maxilla]);

  useEffect(() => {
    buildTrail();
  }, [buildTrail]);

  const capture = useCallback(() => {
    const trail = trailRef.current;
    const model = mandibleRef.current;
    if (!trail || !model) {
      return;
    }

    trail.capture(model.geometry, buildMandibleMatrix(model.geometry, poseRef.current));
    lastCaptureRef.current = performance.now();
    setTrailStats(trail.getStats());
    setTrailVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (!trailEnabled || !trailRef.current) {
      return;
    }

    // The first station is recorded immediately, the rest are throttled so a
    // 60 fps playback does not spend its whole budget on trail captures.
    if (performance.now() - lastCaptureRef.current < TRAIL_CAPTURE_MS) {
      return;
    }

    capture();
  }, [capture, pose, trailEnabled]);

  // Capture the final pose as soon as the movement stops.
  useEffect(() => {
    if (!trailEnabled || playing) {
      return;
    }
    capture();
  }, [capture, playing, trailEnabled]);

  const resetTrail = useCallback(() => {
    const trail = trailRef.current;
    if (!trail) {
      return;
    }
    trail.reset();
    setTrailStats(trail.getStats());
    setTrailVersion((version) => version + 1);
  }, []);

  const setTrailEnabled = useCallback((enabled: boolean) => {
    setTrailEnabledState(enabled);
    if (enabled) {
      lastCaptureRef.current = 0;
    }
  }, []);

  const setMode = useCallback((next: MotionMode) => {
    setModeState(next);
    setT(0);
  }, []);

  const setTValue = useCallback((next: number) => {
    setPlaying(false);
    setT(Math.min(Math.max(next, 0), 1));
  }, []);

  const togglePlay = useCallback(() => {
    setPlaying((current) => !current);
  }, []);

  const updateParams = useCallback((patch: Partial<ArticulatorParams>) => {
    setParams((current) => ({ ...current, ...patch }));
  }, []);

  const resetParams = useCallback(() => {
    setParams(DEFAULT_ARTICULATOR_PARAMS);
  }, []);

  const toggleGizmo = useCallback(() => {
    setShowGizmo((current) => !current);
  }, []);

  const reset = useCallback(() => {
    setPlaying(false);
    setT(0);
  }, []);

  const telemetry = useMemo(
    () => (condyles ? motionTelemetry(mode, t, params, condyles) : null),
    [condyles, mode, params, t],
  );

  // Static helper geometry: the hinge axis and the condylar paths of the
  // current mode. Deliberately independent of `t` so it is not rebuilt on every
  // playback frame.
  const gizmo = useMemo<ArticulatorGizmo | null>(() => {
    if (!condyles) {
      return null;
    }

    const paths = condylarPaths(mode, params, condyles);

    return {
      hinge: [condyles.left.clone(), condyles.right.clone()],
      rightPath: paths.right,
      leftPath: paths.left,
    };
  }, [condyles, mode, params]);

  const condylePoints = useMemo<[Vector3, Vector3] | null>(() => {
    if (!condyles || !mandible) {
      return null;
    }

    const matrix = buildMandibleMatrix(
      mandible.geometry,
      poseAt(mode, t, params, condyles, pivot),
    );
    const positions = condylePositions(matrix, condyles);
    return [positions.left, positions.right];
  }, [condyles, mandible, mode, params, pivot, t]);

  return {
    ready,
    mode,
    setMode,
    playing,
    togglePlay,
    speed,
    setSpeed,
    t,
    setT: setTValue,
    params,
    updateParams,
    resetParams,
    telemetry,
    gizmo,
    condylePoints,
    showGizmo,
    toggleGizmo,
    trailEnabled,
    setTrailEnabled,
    trail: trailRef.current,
    trailStats,
    trailVersion,
    resetTrail,
    reset,
  };
}
