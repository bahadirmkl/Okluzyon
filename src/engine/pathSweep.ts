import { Matrix4, Vector3, type BufferGeometry } from 'three';
import {
  hingeAxisVector,
  hingeMatrix,
  matrixToPose,
  motionMatrix,
  sampleMotion,
  type ArticulatorParams,
  type CondyleGeometry,
  type MotionMode,
} from './articulatorKinematics';
import {
  MAX_SEARCH_DISTANCE_MM,
  createDistanceProbe,
  type AnalysisSurface,
} from './occlusionAnalysis';
import type { MandiblePose } from '../types';

/**
 * Full-path envelope sweep (phase 4/5).
 *
 * Playback captures the trail whenever the renderer happens to produce a frame,
 * so a fast slider drag skips phases. The sweep instead walks the movement
 * deterministically from t = 0 to t = 1, which makes the envelope exact and
 * reproducible.
 *
 * The work is exposed as a step-wise job so the panel can run it across frames,
 * show progress and cancel it, while the headless tests drive the same job
 * synchronously.
 */

/** Stations sampled across the movement. Dense enough for a smooth envelope. */
export const SWEEP_STATIONS = 36;

/** Vertices used for the cheap relief search before the exact refinement. */
const RELIEF_SAMPLES = 1400;

/**
 * Relief aims this far above contact. Targeting a hair of clearance instead of
 * exactly 0.00 mm keeps floating-point noise from leaving vertices on the
 * negative side of the sign test.
 */
export const RELIEF_TARGET_MM = 0.002;

/** Guard rail so a modelling error cannot rotate the jaw out of the scene. */
export const MAX_RELIEF_DEG = 6;

const DEG = 180 / Math.PI;

export interface SweepOptions {
  mode: MotionMode;
  params: ArticulatorParams;
  condyles: CondyleGeometry;
  pivot: Vector3;
  mandible: BufferGeometry;
  maxilla: AnalysisSurface;
  stations?: number;
  /** Enable tooth-guided deflection. */
  deflect?: boolean;
  maxReliefDeg?: number;
}

export interface SweepStation {
  t: number;
  pose: MandiblePose;
  /** Smallest signed distance at this station, after relief. */
  minDistance: number;
  /** Smallest signed distance the rigid path would have produced. */
  rawMinDistance: number;
  /** Extra hinge rotation applied to clear the interference, degrees. */
  reliefDeg: number;
  /** Clearance gained by that rotation at the deepest point, mm. */
  reliefMm: number;
}

export interface SweepResult {
  mode: MotionMode;
  deflect: boolean;
  stations: SweepStation[];
  /** Smallest signed distance each vertex reached along the path. */
  envelope: Float32Array;
  /**
   * Local-space unit vector that leaves the opposing arch for the station where
   * that vertex went deepest. Virtual grinding needs it: the surface normal is
   * a poor exit direction on cusp flanks.
   */
  reliefDirection: Float32Array;
  minDistance: number | null;
  collisions: number;
  contacts: number;
  vertexCount: number;
  reliefMaxMm: number;
  reliefMaxDeg: number;
  reliefStations: number;
  durationMs: number;
}

export interface SweepProgress {
  /** Stations completed. */
  station: number;
  total: number;
  minDistance: number | null;
}

export interface SweepJob {
  total: number;
  /** Advance one station. Returns false when the sweep is finished. */
  step: () => boolean;
  progress: () => SweepProgress;
  /** Final result, or null while stations remain. */
  result: () => SweepResult | null;
}

/** Resolve on the next painted frame, or on a macrotask in non-UI hosts. */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function distanceToAxis(point: Vector3, axis: Vector3, origin: Vector3): number {
  const relative = point.clone().sub(origin);
  const along = relative.dot(axis);
  return relative.addScaledVector(axis, -along).length();
}

/** Step-wise sweep: one station per `step()` call. */
export function createSweepJob(options: SweepOptions): SweepJob {
  const startedAt = performance.now();
  const {
    mode,
    params,
    condyles,
    pivot,
    mandible,
    maxilla,
    deflect = false,
    maxReliefDeg = MAX_RELIEF_DEG,
  } = options;

  const position = mandible.getAttribute('position');
  if (!position) {
    throw new Error('Yörünge taraması için pozisyon verisi gerekli.');
  }

  const stationCount = Math.max(2, Math.round(options.stations ?? SWEEP_STATIONS));
  const vertexCount = position.count;
  const envelope = new Float32Array(vertexCount).fill(Infinity);
  const reliefDirection = new Float32Array(vertexCount * 3);
  const probe = createDistanceProbe(maxilla, MAX_SEARCH_DISTANCE_MM);
  const axis = hingeAxisVector(condyles);
  const point = new Vector3();
  const closest = new Vector3();
  const localDirection = new Vector3();
  const deepest = new Vector3();

  const stride = Math.max(1, Math.floor(vertexCount / RELIEF_SAMPLES));
  const coarse: number[] = [];
  for (let i = 0; i < vertexCount; i += stride) {
    coarse.push(i);
  }

  interface ScanOptions {
    coarse?: boolean;
    fold?: boolean;
    locate?: boolean;
  }

  const scan = (matrix: Matrix4, scanOptions: ScanOptions = {}): number => {
    const { coarse: useCoarse = false, fold = false, locate = false } = scanOptions;
    const list = useCoarse ? coarse : null;
    const total = list ? list.length : vertexCount;
    const inverse = fold ? matrix.clone().invert() : null;
    let min = Infinity;

    for (let k = 0; k < total; k += 1) {
      const index = list ? list[k] : k;
      point.fromBufferAttribute(position, index).applyMatrix4(matrix);
      const distance = fold ? probe.signedDistanceTo(point, closest) : probe.signedDistance(point);

      if (distance === null) {
        continue;
      }

      if (distance < min) {
        min = distance;
        if (locate) {
          deepest.copy(point);
        }
      }

      if (fold && inverse && distance < envelope[index]) {
        envelope[index] = distance;
        localDirection.subVectors(closest, point).normalize().transformDirection(inverse);
        reliefDirection[index * 3] = localDirection.x;
        reliefDirection[index * 3 + 1] = localDirection.y;
        reliefDirection[index * 3 + 2] = localDirection.z;
      }
    }

    return min;
  };

  const stations: SweepStation[] = [];
  let reliefMaxMm = 0;
  let reliefMaxDeg = 0;
  let reliefStations = 0;
  let index = 0;
  let lastMin: number | null = null;

  const step = (): boolean => {
    if (index >= stationCount) {
      return false;
    }

    const t = index / (stationCount - 1);
    const motion = sampleMotion(mode, t, params, condyles);
    let matrix = motionMatrix(motion, params, condyles);

    const rawMinDistance = scan(matrix, { fold: false });
    let reliefDeg = 0;

    if (deflect && Number.isFinite(rawMinDistance) && rawMinDistance < 0) {
      let current = scan(matrix, { coarse: true, locate: true });
      for (let iteration = 0; iteration < 8; iteration += 1) {
        if (current >= RELIEF_TARGET_MM) {
          break;
        }
        const radius = Math.max(distanceToAxis(deepest, axis, condyles.hingeCenter), 6);
        const angle = (RELIEF_TARGET_MM - current) / radius;
        const stepDeg = angle * DEG;
        if (reliefDeg + stepDeg > maxReliefDeg) {
          break;
        }
        matrix = hingeMatrix(angle, condyles).multiply(matrix);
        reliefDeg += stepDeg;
        current = scan(matrix, { coarse: true, locate: true });
      }

      let exact = scan(matrix, { locate: true });
      for (let iteration = 0; iteration < 5; iteration += 1) {
        if (exact >= RELIEF_TARGET_MM) {
          break;
        }
        const radius = Math.max(distanceToAxis(deepest, axis, condyles.hingeCenter), 6);
        const angle = (RELIEF_TARGET_MM - exact) / radius;
        const stepDeg = angle * DEG;
        if (reliefDeg + stepDeg > maxReliefDeg) {
          break;
        }
        matrix = hingeMatrix(angle, condyles).multiply(matrix);
        reliefDeg += stepDeg;
        exact = scan(matrix, { locate: true });
      }
    }

    const minDistance = scan(matrix, { fold: true });
    const reliefMm = Math.max(0, (Number.isFinite(minDistance) ? minDistance : 0) - rawMinDistance);

    if (reliefDeg > 0.001) {
      reliefStations += 1;
      reliefMaxDeg = Math.max(reliefMaxDeg, reliefDeg);
      reliefMaxMm = Math.max(reliefMaxMm, reliefMm);
    }

    stations.push({
      t,
      pose: matrixToPose(matrix, pivot),
      minDistance: Number.isFinite(minDistance) ? minDistance : 0,
      rawMinDistance: Number.isFinite(rawMinDistance) ? rawMinDistance : 0,
      reliefDeg,
      reliefMm,
    });

    lastMin = Number.isFinite(minDistance) ? minDistance : null;
    index += 1;
    return index < stationCount;
  };

  let cached: SweepResult | null = null;

  const build = (): SweepResult => {
    let min = Infinity;
    let collisions = 0;
    let contacts = 0;
    for (let i = 0; i < envelope.length; i += 1) {
      const distance = envelope[i];
      if (!Number.isFinite(distance)) {
        continue;
      }
      min = Math.min(min, distance);
      if (distance < 0) {
        collisions += 1;
      } else if (distance < 0.1) {
        contacts += 1;
      }
    }

    return {
      mode,
      deflect,
      stations,
      envelope,
      reliefDirection,
      minDistance: Number.isFinite(min) ? min : null,
      collisions,
      contacts,
      vertexCount,
      reliefMaxMm,
      reliefMaxDeg,
      reliefStations,
      durationMs: performance.now() - startedAt,
    };
  };

  return {
    total: stationCount,
    step,
    progress: () => ({ station: index, total: stationCount, minDistance: lastMin }),
    result: () => {
      if (index < stationCount) {
        return null;
      }
      if (!cached) {
        cached = build();
      }
      return cached;
    },
  };
}

/** Synchronous sweep, used by the headless verification. */
export function sweepPath(options: SweepOptions): SweepResult {
  const job = createSweepJob(options);
  while (job.step()) {
    // run to completion
  }
  return job.result() ?? createSweepJob(options).result()!;
}

export interface SweepAsyncHooks {
  onProgress?: (progress: SweepProgress) => void;
  isCancelled?: () => boolean;
}

/** Run the sweep across animation frames. Returns null when cancelled. */
export async function sweepPathAsync(
  options: SweepOptions,
  hooks: SweepAsyncHooks = {},
): Promise<SweepResult | null> {
  const job = createSweepJob(options);

  while (job.step()) {
    hooks.onProgress?.(job.progress());
    await nextFrame();
    if (hooks.isCancelled?.()) {
      return null;
    }
  }

  hooks.onProgress?.(job.progress());
  return job.result();
}
