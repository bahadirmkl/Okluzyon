import { Euler, Matrix4, Vector3 } from 'three';
import { createDistanceProbe, type DistanceProbe } from './occlusionAnalysis';
import {
  buildMandibleMatrix,
  getGeometryPivot,
  vectorToPose,
  type PoseVector,
} from './mandibleTransform';
import type { LoadedModel, MandiblePose } from '../types';

/**
 * Auto-occlusion solver (phase 2).
 *
 * Minimises
 *   L(T) = λd·D(T) + λc·C(T) + λa·A(T) + λk·[max(0, S₀ - S(T))]²
 * over the 6-DoF rigid transform of the mandible, without any bite record:
 *
 *   D  mean clipped squared distance of the occlusal control points
 *   C  squared penetration depth: the mean over the control points plus the
 *      deepest single hit, so a few deep cusps cannot hide in the average
 *   A  anatomical regularisation (lateral slide, tilt, yaw)
 *   S  smoothed contact support in the 0 – 0.25 mm band
 *   S₀ contact support at the starting pose
 *
 * The optimisation is a derivative-free coordinate search (coarse → fine),
 * evaluated step by step so the caller can render the closure live.
 */

export interface OcclusionWeights {
  /** λd — surface distance weight. */
  distance: number;
  /** λc — interpenetration penalty weight. */
  collision: number;
  /** λa — anatomical regularisation weight. */
  anatomical: number;
  /** λk — lost contact support weight. */
  support: number;
}

export const DEFAULT_OCCLUSION_WEIGHTS: OcclusionWeights = {
  distance: 1,
  collision: 40,
  anatomical: 2,
  support: 3,
};

/**
 * Distances are clipped here so a single far-away cusp cannot dominate the
 * loss. The cap must stay above the largest gap the solver should close:
 * a saturated term has no gradient and the search would stall.
 */
export const DISTANCE_CAP_MM = 4;
export const CONTACT_MAX_MM = 0.25;
export const SUPPORT_RAMP_MM = 0.04;
export const SOLVER_SEARCH_MM = 8;
const TARGET_CONTROL_POINTS = 800;
const MAX_EVALUATIONS = 7000;
const MAX_SWEEPS = 260;

const INITIAL_STEPS = [0.9, 0.9, 0.9, 1.4, 1.4, 1.4, 0.8, 0.8, 0.8, 0.8];
const MIN_STEPS = [0.005, 0.005, 0.005, 0.01, 0.01, 0.01, 0.02, 0.02, 0.02, 0.02];
const MAX_ATTEMPTS_PER_AXIS = 14;

const UNIT_DIRECTIONS: PoseVector[] = [
  [1, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0],
  [0, 0, 0, 1, 0, 0],
  [0, 0, 0, 0, 1, 0],
  [0, 0, 0, 0, 0, 1],
];

/**
 * Coupled search directions: seat the jaw while untilting it. Pure axis moves
 * get trapped where a tilt keeps one side in contact - closing alone collides,
 * untilting alone loses that contact - and only the combined move improves the
 * loss. 2.7°/mm is the tilt a millimetre of vertical travel produces across the
 * arch half width.
 */
const COUPLED_DIRECTIONS: PoseVector[] = [
  [0, 1, 0, 0, 0, -2.7],
  [0, 1, 0, 0, 0, 2.7],
  [0, 1, 0, -2.7, 0, 0],
  [0, 1, 0, 2.7, 0, 0],
];

const DIRECTIONS: PoseVector[] = [...UNIT_DIRECTIONS, ...COUPLED_DIRECTIONS];

export interface SolverMetrics {
  distance: number;
  collision: number;
  anatomical: number;
  support: number;
  supportBaseline: number;
  loss: number;
}

export interface SolverProgress {
  pose: MandiblePose;
  metrics: SolverMetrics;
  iteration: number;
  /** 0 – 1, derived from how far the search step has shrunk. */
  progress: number;
  evaluations: number;
}

export interface AutoOcclusionOptions {
  maxilla: LoadedModel;
  mandible: LoadedModel;
  startPose: MandiblePose;
  weights?: OcclusionWeights;
  onProgress?: (progress: SolverProgress) => void;
  onFinish?: (progress: SolverProgress) => void;
}

export type SolverStopReason = 'converged' | 'budget' | 'stopped';

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Pick a deterministic subset of mandible vertices that faces the maxilla.
 * Candidates are ranked by their distance to the opposing surface at the
 * starting pose, then thinned evenly so the sample spreads over the arch
 * instead of clustering on the single highest cusp.
 */
export function sampleOcclusalControlPoints(
  maxilla: LoadedModel,
  mandible: LoadedModel,
  startPose: MandiblePose,
  targetCount: number = TARGET_CONTROL_POINTS,
): Float32Array {
  const position = mandible.geometry.getAttribute('position');
  if (!position) {
    throw new Error('Mandibula geometrisi pozisyon verisi içermiyor.');
  }

  const probe = createDistanceProbe(
    { geometry: maxilla.geometry, matrixWorld: new Matrix4() },
    SOLVER_SEARCH_MM,
  );
  const matrix = buildMandibleMatrix(mandible.geometry, startPose);
  const point = new Vector3();

  const stride = Math.max(1, Math.floor(position.count / 9000));
  const ranked: { index: number; distance: number }[] = [];

  for (let i = 0; i < position.count; i += stride) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix);
    const distance = probe.signedDistance(point);
    if (distance === null) {
      continue;
    }
    ranked.push({ index: i, distance: Math.abs(distance) });
  }

  ranked.sort((a, b) => a.distance - b.distance);

  // Concentrate the sample on the occlusal table: the control set has to be the
  // surface that can actually touch, otherwise a deep interference at a cusp
  // tip is diluted by thousands of vertices that never meet the other arch.
  const usable = ranked.filter((entry) => entry.distance <= SOLVER_SEARCH_MM);
  const focused = usable.length > 0 ? usable : ranked;
  const pool = focused.slice(0, Math.min(focused.length, targetCount * 3));
  const count = Math.min(targetCount, pool.length);

  if (count === 0) {
    return new Float32Array(0);
  }

  const step = pool.length / count;
  const points = new Float32Array(count * 3);

  for (let k = 0; k < count; k += 1) {
    const entry = pool[Math.min(Math.floor(k * step), pool.length - 1)];
    points[k * 3] = position.getX(entry.index);
    points[k * 3 + 1] = position.getY(entry.index);
    points[k * 3 + 2] = position.getZ(entry.index);
  }

  return points;
}

/** Evaluates every loss term for one candidate pose. */
class LossEvaluator {
  private readonly probe: DistanceProbe;
  private readonly controlPoints: Float32Array;
  private readonly pivot: Vector3;
  private readonly weights: OcclusionWeights;

  private readonly euler = new Euler(0, 0, 0, 'XYZ');
  private readonly matrix = new Matrix4();
  private readonly rotation = new Matrix4();
  private readonly translation = new Matrix4();
  private readonly pivotTranslation = new Matrix4();
  private readonly point = new Vector3();

  constructor(
    options: AutoOcclusionOptions,
    controlPoints: Float32Array,
    weights: OcclusionWeights,
  ) {
    this.probe = createDistanceProbe(
      { geometry: options.maxilla.geometry, matrixWorld: new Matrix4() },
      SOLVER_SEARCH_MM,
    );
    this.controlPoints = controlPoints;
    this.pivot = getGeometryPivot(options.mandible.geometry);
    this.weights = weights;
  }

  /** Build the mandible world matrix without allocating per evaluation. */
  private updateMatrix(pose: PoseVector): void {
    this.euler.set(
      (pose[3] * Math.PI) / 180,
      (pose[4] * Math.PI) / 180,
      (pose[5] * Math.PI) / 180,
      'XYZ',
    );
    this.matrix.makeRotationFromEuler(this.euler);
    this.rotation.copy(this.matrix);

    this.translation.makeTranslation(
      this.pivot.x + pose[0],
      this.pivot.y + pose[1],
      this.pivot.z + pose[2],
    );
    this.pivotTranslation.makeTranslation(-this.pivot.x, -this.pivot.y, -this.pivot.z);

    this.matrix.copy(this.translation);
    this.matrix.multiply(this.rotation);
    this.matrix.multiply(this.pivotTranslation);
  }

  evaluate(pose: PoseVector, supportBaseline: number): SolverMetrics {
    this.updateMatrix(pose);

    let distanceSum = 0;
    let collisionSum = 0;
    let deepestPenetration = 0;
    let supportSum = 0;
    const count = this.controlPoints.length / 3;

    for (let i = 0; i < count; i += 1) {
      this.point
        .set(
          this.controlPoints[i * 3],
          this.controlPoints[i * 3 + 1],
          this.controlPoints[i * 3 + 2],
        )
        .applyMatrix4(this.matrix);

      const signed = this.probe.signedDistance(this.point);
      const distance = signed === null ? DISTANCE_CAP_MM : signed;

      if (distance < 0) {
        collisionSum += distance * distance;
        if (-distance > deepestPenetration) {
          deepestPenetration = -distance;
        }
        distanceSum += DISTANCE_CAP_MM * DISTANCE_CAP_MM;
      } else {
        const capped = Math.min(distance, DISTANCE_CAP_MM);
        distanceSum += capped * capped;
      }

      // Smooth 0 – 0.25 mm contact membership (0 below the surface).
      if (distance > 0) {
        supportSum +=
          smoothstep(0, SUPPORT_RAMP_MM, distance) *
          (1 - smoothstep(CONTACT_MAX_MM, CONTACT_MAX_MM + SUPPORT_RAMP_MM * 2, distance));
      }
    }

    const distanceTerm = count > 0 ? distanceSum / count : 0;
    // Averaging alone lets a handful of deep cusps hide: with interlocking
    // anatomy, digging in lowers D more than a diluted mean penalty costs.
    // The peak depth is therefore penalised on its own.
    const collisionTerm =
      (count > 0 ? collisionSum / count : 0) + deepestPenetration * deepestPenetration;
    const support = count > 0 ? supportSum / count : 0;

    const lateral = pose[0] / 3;
    const depth = pose[2] / 3;
    const tiltX = pose[3] / 8;
    const yaw = pose[4] / 15;
    const tiltZ = pose[5] / 8;
    const anatomical =
      lateral * lateral +
      depth * depth +
      tiltX * tiltX +
      yaw * yaw +
      tiltZ * tiltZ;

    const lostSupport = Math.max(0, supportBaseline - support);

    const loss =
      this.weights.distance * distanceTerm +
      this.weights.collision * collisionTerm +
      this.weights.anatomical * anatomical +
      this.weights.support * lostSupport * lostSupport;

    return {
      distance: distanceTerm,
      collision: collisionTerm,
      anatomical,
      support,
      supportBaseline,
      loss,
    };
  }
}

/**
 * Step-by-step solver. Call `step(budget)` until it returns false; the caller
 * decides how many evaluations to spend per animation frame.
 */
export class AutoOcclusionSolver {
  readonly controlPointCount: number;

  private readonly evaluator: LossEvaluator;
  private readonly initialStep = INITIAL_STEPS[0];
  private readonly startPose: MandiblePose;

  private pose: PoseVector;
  private metrics: SolverMetrics;
  private bestLoss: number;
  private supportBaseline: number;

  private axis = 0;
  private sign = 1;
  private attempts = 0;
  private pending = false;
  private candidate: PoseVector;
  private candidateMetrics: SolverMetrics | null = null;

  private steps: number[] = [...INITIAL_STEPS];
  private sweep = 0;
  private readonly axisImproved: boolean[] = INITIAL_STEPS.map(() => false);
  private evaluations = 0;
  private done = false;
  private reason: SolverStopReason = 'converged';

  constructor(options: AutoOcclusionOptions) {
    const weights = options.weights ?? DEFAULT_OCCLUSION_WEIGHTS;
    const controlPoints = sampleOcclusalControlPoints(
      options.maxilla,
      options.mandible,
      options.startPose,
    );

    this.controlPointCount = controlPoints.length / 3;
    this.evaluator = new LossEvaluator(options, controlPoints, weights);
    this.startPose = options.startPose;
    this.pose = [
      options.startPose.x,
      options.startPose.y,
      options.startPose.z,
      options.startPose.rotX,
      options.startPose.rotY,
      options.startPose.rotZ,
    ];
    this.candidate = [...this.pose];

    const baseline = this.evaluator.evaluate(this.pose, 0);
    this.supportBaseline = baseline.support;
    this.metrics = { ...baseline, supportBaseline: baseline.support };
    this.bestLoss = baseline.loss;
  }

  getPose(): MandiblePose {
    return vectorToPose(this.pose);
  }

  getMetrics(): SolverMetrics {
    return this.metrics;
  }

  getIteration(): number {
    return this.sweep;
  }

  getEvaluations(): number {
    return this.evaluations;
  }

  getStopReason(): SolverStopReason {
    return this.reason;
  }

  isDone(): boolean {
    return this.done;
  }

  getProgress(): number {
    const maxStep = Math.max(this.steps[0], this.steps[3]);
    const minStep = Math.min(MIN_STEPS[0], MIN_STEPS[3]);
    const span = Math.log(this.initialStep / minStep);
    const remaining = Math.log(Math.max(maxStep, minStep) / minStep);
    return Math.min(Math.max(1 - remaining / span, 0), 1);
  }

  getProgressSnapshot(): SolverProgress {
    return {
      pose: this.getPose(),
      metrics: this.metrics,
      iteration: this.sweep,
      progress: this.getProgress(),
      evaluations: this.evaluations,
    };
  }

  stop(): void {
    if (!this.done) {
      this.reason = 'stopped';
      this.done = true;
    }
  }

  /** The pose the search started from (used to reset test perturbations). */
  getStartPose(): MandiblePose {
    return this.startPose;
  }

  /**
   * Spend up to `budget` loss evaluations. Returns true while the search is
   * still running.
   */
  step(budget = 1): boolean {
    let used = 0;

    while (!this.done && used < budget) {
      if (!this.pending) {
        if (this.axis >= DIRECTIONS.length) {
          this.finishSweep();
          continue;
        }
        this.prepareCandidate();
      }

      this.candidateMetrics = this.evaluator.evaluate(
        this.candidate,
        this.supportBaseline,
      );
      this.evaluations += 1;
      used += 1;
      this.pending = false;

      const improved = this.candidateMetrics.loss < this.bestLoss - 1e-10;

      if (improved) {
        this.pose = [...this.candidate];
        this.metrics = this.candidateMetrics;
        this.bestLoss = this.candidateMetrics.loss;
        this.axisImproved[this.axis] = true;
        this.attempts += 1;

        if (this.attempts >= MAX_ATTEMPTS_PER_AXIS) {
          this.advanceAxis();
        }
        // Otherwise keep walking along the same axis and direction.
      } else if (this.sign > 0) {
        this.sign = -1;
        this.attempts += 1;
      } else {
        this.advanceAxis();
      }
    }

    return !this.done;
  }

  private prepareCandidate(): void {
    const direction = DIRECTIONS[this.axis];
    const delta = this.sign * this.steps[this.axis];
    const candidate = [...this.pose] as PoseVector;

    for (let i = 0; i < 6; i += 1) {
      candidate[i] += direction[i] * delta;
    }

    this.candidate = candidate;
  }

  private advanceAxis(): void {
    this.axis += 1;
    this.sign = 1;
    this.attempts = 0;
  }

  private finishSweep(): void {
    this.sweep += 1;

    // Shrink each axis independently. A global shrink would stall: rotations
    // keep improving while a translation axis sits in a too-coarse local
    // minimum and never receives a smaller step.
    for (let i = 0; i < this.steps.length; i += 1) {
      if (!this.axisImproved[i]) {
        this.steps[i] = Math.max(this.steps[i] * 0.5, MIN_STEPS[i]);
      }
      this.axisImproved[i] = false;
    }
    this.axis = 0;
    this.sign = 1;
    this.attempts = 0;

    const translationDone = this.steps[0] <= MIN_STEPS[0] && this.steps[1] <= MIN_STEPS[1];
    const rotationDone = this.steps[3] <= MIN_STEPS[3] && this.steps[5] <= MIN_STEPS[5];

    if (translationDone && rotationDone) {
      this.done = true;
      this.reason = 'converged';
      return;
    }

    if (this.evaluations >= MAX_EVALUATIONS || this.sweep >= MAX_SWEEPS) {
      this.done = true;
      this.reason = 'budget';
    }
  }
}

export interface AutoOcclusionRun {
  stop: () => void;
  solver: AutoOcclusionSolver;
}

/**
 * Run the solver on requestAnimationFrame so the browser can paint the live
 * closure between batches of evaluations.
 */
export function startAutoOcclusion(
  options: AutoOcclusionOptions,
): AutoOcclusionRun {
  const solver = new AutoOcclusionSolver(options);
  let frame = 0;
  let timer = 0;
  let finished = false;

  const cancelPending = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
  };

  const tick = () => {
    if (finished) {
      return;
    }
    cancelPending();

    const running = solver.step(4);
    options.onProgress?.(solver.getProgressSnapshot());

    if (!running) {
      finished = true;
      options.onFinish?.(solver.getProgressSnapshot());
      return;
    }

    // requestAnimationFrame keeps the closure smooth on a visible tab; the
    // timeout fallback keeps the search alive when frames are throttled or the
    // tab is not being painted.
    frame = requestAnimationFrame(tick);
    timer = window.setTimeout(tick, 90);
  };

  tick();

  return {
    solver,
    stop: () => {
      if (finished) {
        return;
      }
      finished = true;
      cancelPending();
      solver.stop();
      options.onFinish?.(solver.getProgressSnapshot());
    },
  };
}
