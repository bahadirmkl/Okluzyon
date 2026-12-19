import { BufferAttribute, Color, Matrix4, Vector3, type BufferGeometry } from 'three';
import {
  MAX_SEARCH_DISTANCE_MM,
  createDistanceProbe,
  type AnalysisSurface,
} from './occlusionAnalysis';
import { createSweepJob, nextFrame, type SweepOptions, type SweepResult } from './pathSweep';

/**
 * Virtual occlusal adjustment (phase 4/5).
 *
 * Premature contacts found on the static pose or along a swept path are
 * relieved by moving the offending vertices into their own tooth, along the
 * direction that actually leaves the opposing surface (point → closest point).
 * That direction matters: on a cusp flank the surface normal is nearly parallel
 * to the opposing surface, so moving along it slides the vertex sideways
 * instead of shortening the cusp.
 *
 * The correction is then relaxed with a boundary-preserving Taubin pass so the
 * relieved facet blends into the cusp instead of leaving a terrace, and the
 * original positions are kept so the whole correction can be undone exactly.
 */

export interface MeshSnapshot {
  positions: Float32Array;
}

export interface GrindOptions {
  envelope?: Float32Array | null;
  /** Exit directions from the same sweep (3 floats per vertex, local space). */
  directions?: Float32Array | null;
  matrixWorld?: Matrix4 | null;
  /** Extra clearance added on top of the penetration, mm. */
  safetyMm?: number;
  /** Hard limit per vertex so a broken model cannot be carved away. */
  maxDepthMm?: number;
  /** Passes of displacement-field dilation. */
  smoothingPasses?: number;
  /** How much of the neighbourhood average is adopted (0 – 1). */
  smoothingStrength?: number;
  /** Taubin passes over the relieved region (0 disables relaxing). */
  relaxPasses?: number;
}

export interface GrindReport {
  affectedVertices: number;
  maxDepthMm: number;
  meanDepthMm: number;
  /** Rough removed volume, mm³ (depth × vertex area). */
  removedVolumeMm3: number;
  /** Per-vertex removed depth, local space. Drives the removal heatmap. */
  removal: Float32Array;
  /** Residual at the pose that was measured. */
  residual: { minDistance: number | null; collisions: number };
}

export function snapshotGeometry(geometry: BufferGeometry): MeshSnapshot {
  const position = geometry.getAttribute('position');
  if (!(position instanceof BufferAttribute)) {
    throw new Error('Geometri pozisyon verisi içermiyor.');
  }
  return { positions: new Float32Array(position.array as Float32Array) };
}

export function restoreGeometry(
  geometry: BufferGeometry,
  snapshot: MeshSnapshot,
): boolean {
  const position = geometry.getAttribute('position');
  if (
    !(position instanceof BufferAttribute) ||
    position.count * 3 !== snapshot.positions.length
  ) {
    return false;
  }

  (position.array as Float32Array).set(snapshot.positions);
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  const normal = geometry.getAttribute('normal');
  if (normal) {
    normal.needsUpdate = true;
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return true;
}

function buildNeighbors(geometry: BufferGeometry): number[][] {
  const position = geometry.getAttribute('position');
  const count = position.count;
  const neighbors: number[][] = Array.from({ length: count }, () => []);
  const index = geometry.getIndex();
  const triangleCount = Math.floor((index ? index.count : count) / 3);

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const a = index ? index.getX(triangle * 3) : triangle * 3;
    const b = index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1;
    const c = index ? index.getX(triangle * 3 + 2) : triangle * 3 + 2;
    neighbors[a].push(b, c);
    neighbors[b].push(a, c);
    neighbors[c].push(a, b);
  }

  return neighbors;
}

function surfaceArea(geometry: BufferGeometry): number {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const triangleCount = Math.floor((index ? index.count : position.count) / 3);
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  let area = 0;

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const i0 = index ? index.getX(triangle * 3) : triangle * 3;
    const i1 = index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1;
    const i2 = index ? index.getX(triangle * 3 + 2) : triangle * 3 + 2;
    a.fromBufferAttribute(position, i0);
    b.fromBufferAttribute(position, i1);
    c.fromBufferAttribute(position, i2);
    area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
  }

  return area;
}

/**
 * Taubin (λ/μ) relaxation over a vertex set. The alternating positive and
 * negative step removes the high-frequency terrace left by the displacement
 * without shrinking the surface, and vertices outside the set never move.
 */
function taubinRelax(
  geometry: BufferGeometry,
  region: Uint8Array,
  neighbors: number[][],
  passes: number,
): void {
  const position = geometry.getAttribute('position');
  const count = position.count;
  const scratch = new Float32Array(count * 3);
  const lambda = 0.5;
  const mu = -0.53;

  const apply = (factor: number) => {
    scratch.set(position.array as Float32Array);
    for (let i = 0; i < count; i += 1) {
      if (!region[i]) {
        continue;
      }
      const list = neighbors[i];
      if (list.length === 0) {
        continue;
      }

      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < list.length; k += 1) {
        const n = list[k];
        sx += scratch[n * 3];
        sy += scratch[n * 3 + 1];
        sz += scratch[n * 3 + 2];
      }

      const inverse = 1 / list.length;
      position.setXYZ(
        i,
        scratch[i * 3] + factor * (sx * inverse - scratch[i * 3]),
        scratch[i * 3 + 1] + factor * (sy * inverse - scratch[i * 3 + 1]),
        scratch[i * 3 + 2] + factor * (sz * inverse - scratch[i * 3 + 2]),
      );
    }
    position.needsUpdate = true;
  };

  for (let pass = 0; pass < passes; pass += 1) {
    apply(lambda);
    apply(mu);
  }
}

/** Per-vertex residual of the whole mesh against the reference at one pose. */
function measurePose(
  geometry: BufferGeometry,
  reference: AnalysisSurface,
  matrix: Matrix4,
): { minDistance: number | null; collisions: number } {
  const position = geometry.getAttribute('position');
  const probe = createDistanceProbe(reference, MAX_SEARCH_DISTANCE_MM);
  const world = new Vector3();
  let min = Infinity;
  let collisions = 0;

  for (let i = 0; i < position.count; i += 1) {
    world.fromBufferAttribute(position, i).applyMatrix4(matrix);
    const distance = probe.signedDistance(world);
    if (distance === null) {
      continue;
    }
    min = Math.min(min, distance);
    if (distance < 0) {
      collisions += 1;
    }
  }

  return { minDistance: Number.isFinite(min) ? min : null, collisions };
}

/**
 * Relieve every vertex that penetrates the opposing arch and return what was
 * removed. Distances come from the swept envelope when supplied, otherwise the
 * current pose is measured directly.
 */
export function grindPrematureContacts(
  geometry: BufferGeometry,
  reference: AnalysisSurface,
  options: GrindOptions = {},
): GrindReport {
  const position = geometry.getAttribute('position');
  if (!(position instanceof BufferAttribute)) {
    throw new Error('Aşındırma için pozisyon verisi gerekli.');
  }

  const count = position.count;
  const matrix = options.matrixWorld ?? new Matrix4();
  const inverse = matrix.clone().invert();
  const safety = options.safetyMm ?? 0.02;
  const maxDepth = options.maxDepthMm ?? 2;
  const passes = options.smoothingPasses ?? 2;
  const strength = options.smoothingStrength ?? 0.6;
  const relaxPasses = options.relaxPasses ?? 2;
  const envelope = options.envelope ?? null;
  const suppliedDirections = options.directions ?? null;
  const normals = geometry.getAttribute('normal');

  const probe = createDistanceProbe(reference, MAX_SEARCH_DISTANCE_MM);
  const depth = new Float32Array(count);
  const exit = new Float32Array(count * 3);
  const world = new Vector3();
  const closest = new Vector3();
  const direction = new Vector3();

  for (let i = 0; i < count; i += 1) {
    if (normals) {
      direction.set(-normals.getX(i), -normals.getY(i), -normals.getZ(i));
    } else {
      direction.set(0, -1, 0);
    }
    if (direction.lengthSq() < 1e-8) {
      direction.set(0, -1, 0);
    }
    direction.normalize();

    world.fromBufferAttribute(position, i).applyMatrix4(matrix);

    let distance: number | null;
    if (envelope) {
      const value = envelope[i];
      distance = Number.isFinite(value) ? value : null;
    } else {
      distance = probe.signedDistanceTo(world, closest);
    }

    if (distance !== null && distance < 0) {
      if (suppliedDirections && suppliedDirections.length === count * 3) {
        direction.set(
          suppliedDirections[i * 3],
          suppliedDirections[i * 3 + 1],
          suppliedDirections[i * 3 + 2],
        );
      } else {
        const measured = probe.signedDistanceTo(world, closest);
        if (measured !== null) {
          direction.subVectors(closest, world).normalize().transformDirection(inverse);
        }
      }

      if (direction.lengthSq() < 1e-8) {
        direction.set(0, -1, 0);
      }

      depth[i] = Math.min(-distance + safety, maxDepth);
    }

    exit[i * 3] = direction.x;
    exit[i * 3 + 1] = direction.y;
    exit[i * 3 + 2] = direction.z;
  }

  const neighbors = buildNeighbors(geometry);

  if (passes > 0) {
    for (let pass = 0; pass < passes; pass += 1) {
      const previous = depth.slice();
      for (let i = 0; i < count; i += 1) {
        const list = neighbors[i];
        if (list.length === 0) {
          continue;
        }
        let sum = 0;
        let contributors = 0;
        for (let k = 0; k < list.length; k += 1) {
          if (previous[list[k]] > 0) {
            sum += previous[list[k]];
            contributors += 1;
          }
        }
        if (contributors === 0) {
          continue;
        }
        const averaged = (sum / contributors) * strength;
        if (averaged > depth[i]) {
          depth[i] = averaged;
        }
      }
    }
  }

  let affected = 0;
  let maxApplied = 0;
  let sumApplied = 0;
  const removal = new Float32Array(count);

  for (let i = 0; i < count; i += 1) {
    if (depth[i] <= 0) {
      continue;
    }

    position.setXYZ(
      i,
      position.getX(i) + exit[i * 3] * depth[i],
      position.getY(i) + exit[i * 3 + 1] * depth[i],
      position.getZ(i) + exit[i * 3 + 2] * depth[i],
    );

    removal[i] = depth[i];
    affected += 1;
    maxApplied = Math.max(maxApplied, depth[i]);
    sumApplied += depth[i];
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();

  // Relax the relieved facet, but never at the cost of a new interference.
  if (relaxPasses > 0 && affected > 0) {
    const before = new Float32Array(position.array as Float32Array);
    const baseline = measurePose(geometry, reference, matrix);

    const region = new Uint8Array(count);
    for (let i = 0; i < count; i += 1) {
      if (depth[i] > 0) {
        region[i] = 1;
        for (let k = 0; k < neighbors[i].length; k += 1) {
          region[neighbors[i][k]] = 1;
        }
      }
    }

    taubinRelax(geometry, region, neighbors, relaxPasses);
    geometry.computeVertexNormals();

    const relaxed = measurePose(geometry, reference, matrix);
    const worse =
      (relaxed.minDistance ?? 0) < (baseline.minDistance ?? 0) - 1e-4 ||
      relaxed.collisions > baseline.collisions;

    if (worse) {
      (position.array as Float32Array).set(before);
      position.needsUpdate = true;
      geometry.computeVertexNormals();
    }
  }

  const refreshed = geometry.getAttribute('normal');
  if (refreshed) {
    refreshed.needsUpdate = true;
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const residual = measurePose(geometry, reference, matrix);
  const vertexArea = surfaceArea(geometry) / Math.max(count, 1);

  return {
    affectedVertices: affected,
    maxDepthMm: maxApplied,
    meanDepthMm: affected > 0 ? sumApplied / affected : 0,
    removedVolumeMm3: sumApplied * vertexArea,
    removal,
    residual,
  };
}

export interface PathGrindOptions {
  /** Movement that defines the interferences, minus the meshes themselves. */
  sweep: Omit<SweepOptions, 'mandible' | 'maxilla'>;
  maxIterations?: number;
  toleranceMm?: number;
  grind?: GrindOptions;
}

export interface PathGrindReport extends GrindReport {
  iterations: number;
  /** Envelope measured after the last correction. */
  sweep: SweepResult;
  /** Cumulative removed depth per vertex. */
  removal: Float32Array;
}

export interface PathGrindProgress {
  phase: 'sweep' | 'grind';
  iteration: number;
  maxIterations: number;
  station: number;
  stations: number;
  collisions: number;
  minDistance: number | null;
}

function* grindSteps(
  geometry: BufferGeometry,
  reference: AnalysisSurface,
  options: PathGrindOptions,
): Generator<PathGrindProgress, PathGrindReport> {
  const targetClearance = options.toleranceMm ?? 0.001;
  const maxIterations = options.maxIterations ?? 4;
  const matrixWorld = options.grind?.matrixWorld ?? new Matrix4();
  const count = geometry.getAttribute('position').count;

  const removal = new Float32Array(count);
  let affected = 0;
  let maxDepth = 0;
  let depthSum = 0;
  let volume = 0;
  let iterations = 0;

  const runSweep = function* (): Generator<PathGrindProgress, SweepResult> {
    const job = createSweepJob({ ...options.sweep, mandible: geometry, maxilla: reference });
    let finished = job.step();
    while (finished) {
      const progress = job.progress();
      yield {
        phase: 'sweep',
        iteration: iterations,
        maxIterations,
        station: progress.station,
        stations: progress.total,
        collisions: 0,
        minDistance: progress.minDistance,
      };
      finished = job.step();
    }
    const progress = job.progress();
    yield {
      phase: 'sweep',
      iteration: iterations,
      maxIterations,
      station: progress.station,
      stations: progress.total,
      collisions: 0,
      minDistance: progress.minDistance,
    };
    return job.result() as SweepResult;
  };

  let result = yield* runSweep();

  while (iterations < maxIterations && (result.minDistance ?? 0) < targetClearance) {
    const pass = grindPrematureContacts(geometry, reference, {
      ...options.grind,
      envelope: result.envelope,
      directions: result.reliefDirection,
      matrixWorld,
    });

    iterations += 1;
    affected += pass.affectedVertices;
    maxDepth = Math.max(maxDepth, pass.maxDepthMm);
    depthSum += pass.meanDepthMm * pass.affectedVertices;
    volume += pass.removedVolumeMm3;
    for (let i = 0; i < count; i += 1) {
      removal[i] += pass.removal[i];
    }

    result = yield* runSweep();
    yield {
      phase: 'grind',
      iteration: iterations,
      maxIterations,
      station: result.stations.length,
      stations: result.stations.length,
      collisions: result.collisions,
      minDistance: result.minDistance,
    };
  }

  // Final polish: un-smoothed, wider margin. Relaxation is deliberately off
  // here - it reshapes the facet just enough to leave a few micrometres of
  // penetration behind on a grazing cusp.
  for (let polish = 0; polish < 2 && (result.minDistance ?? 0) < 0; polish += 1) {
    const pass = grindPrematureContacts(geometry, reference, {
      ...options.grind,
      envelope: result.envelope,
      directions: result.reliefDirection,
      matrixWorld,
      safetyMm: 0.06 + polish * 0.04,
      smoothingPasses: 0,
      relaxPasses: 0,
    });

    iterations += 1;
    affected += pass.affectedVertices;
    maxDepth = Math.max(maxDepth, pass.maxDepthMm);
    depthSum += pass.meanDepthMm * pass.affectedVertices;
    volume += pass.removedVolumeMm3;
    for (let i = 0; i < count; i += 1) {
      removal[i] += pass.removal[i];
    }

    result = yield* runSweep();
  }

  return {
    affectedVertices: affected,
    maxDepthMm: maxDepth,
    meanDepthMm: affected > 0 ? depthSum / affected : 0,
    removedVolumeMm3: volume,
    removal,
    residual: {
      minDistance: result.minDistance,
      collisions: result.collisions,
    },
    iterations,
    sweep: result,
  };
}

/** Blocking variant, used by the headless verification. */
export function grindPathPrematureContacts(
  geometry: BufferGeometry,
  reference: AnalysisSurface,
  options: PathGrindOptions,
): PathGrindReport {
  const iterator = grindSteps(geometry, reference, options);
  let next = iterator.next();
  while (!next.done) {
    next = iterator.next();
  }
  return next.value;
}

/** Frame-sliced variant: progress per station, cancellable between frames. */
export async function grindPathAsync(
  geometry: BufferGeometry,
  reference: AnalysisSurface,
  options: PathGrindOptions,
  hooks: { onProgress?: (progress: PathGrindProgress) => void; isCancelled?: () => boolean } = {},
): Promise<PathGrindReport | null> {
  const iterator = grindSteps(geometry, reference, options);
  let next = iterator.next();

  while (!next.done) {
    hooks.onProgress?.(next.value);
    await nextFrame();
    if (hooks.isCancelled?.()) {
      return null;
    }
    next = iterator.next();
  }

  return next.value;
}

const REMOVAL_STOPS: { depth: number; color: Color }[] = [
  { depth: 0.005, color: new Color('#8b5cf6') },
  { depth: 0.08, color: new Color('#a78bfa') },
  { depth: 0.25, color: new Color('#eab308') },
  { depth: 0.5, color: new Color('#e11d48') },
];

const BASE = new Color('#e2e8f0');

/** Paint the accumulated removal depth as its own heatmap. */
export function paintRemovalMap(geometry: BufferGeometry, removal: Float32Array): void {
  const position = geometry.getAttribute('position');
  if (!position) {
    return;
  }

  let colors = geometry.getAttribute('color');
  if (!(colors instanceof BufferAttribute) || colors.count !== position.count) {
    colors = new BufferAttribute(new Float32Array(position.count * 3), 3);
    geometry.setAttribute('color', colors);
  }

  const array = colors.array as Float32Array;
  const tint = new Color();

  for (let i = 0; i < position.count; i += 1) {
    const depth = removal[i] ?? 0;
    if (depth <= 0.004) {
      tint.copy(BASE);
    } else if (depth >= 0.5) {
      tint.copy(REMOVAL_STOPS[3].color);
    } else {
      tint.copy(REMOVAL_STOPS[0].color);
      for (let s = 1; s < REMOVAL_STOPS.length; s += 1) {
        const previous = REMOVAL_STOPS[s - 1];
        const current = REMOVAL_STOPS[s];
        if (depth <= current.depth) {
          const span = current.depth - previous.depth;
          const ratio = span > 0 ? (depth - previous.depth) / span : 0;
          tint.copy(previous.color).lerp(current.color, ratio);
          break;
        }
      }
    }

    array[i * 3] = tint.r;
    array[i * 3 + 1] = tint.g;
    array[i * 3 + 2] = tint.b;
  }

  colors.needsUpdate = true;
}
