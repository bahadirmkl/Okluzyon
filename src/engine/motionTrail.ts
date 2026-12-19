import {
  BufferAttribute,
  Color,
  DynamicDrawUsage,
  Matrix4,
  Vector3,
  type BufferGeometry,
} from 'three';
import {
  BASE_TOOTH_COLOR,
  OCCLUSION_COLORS,
  classifyDistance,
  createDistanceProbe,
  type AnalysisSurface,
  type DistanceProbe,
  type OcclusionBand,
} from './occlusionAnalysis';

/**
 * Cumulative motion envelope (phase 3).
 *
 * While the articulator moves the mandible, every sampled vertex records the
 * smallest signed distance it ever reached against the opposing arch. The
 * result is a permanent heatmap of the whole movement path: a vertex that was
 * only 0.04 mm away at some phase keeps that value, so premature contacts and
 * interferences stay visible after the jaw has moved away.
 */

export const TRAIL_SEARCH_MM = 2;

/** Vertices sampled per arch. 2.4k probes keep the capture under ~10 ms. */
const TARGET_SAMPLES = 2400;

export interface TrailStats {
  /** Smallest signed distance reached anywhere along the path, in mm. */
  minDistance: number | null;
  /** Sampled vertices that went under the opposing surface. */
  collisions: number;
  /** Sampled vertices that entered the 0 – 0.1 mm contact band. */
  contacts: number;
  /** Number of poses captured so far. */
  stations: number;
  /** Number of vertices tracked. */
  sampled: number;
}

const BAND_COLORS: Record<OcclusionBand, Color> = {
  collision: new Color(OCCLUSION_COLORS.collision),
  contact: new Color(OCCLUSION_COLORS.contact),
  near: new Color(OCCLUSION_COLORS.near),
  clearance: new Color(OCCLUSION_COLORS.clearance),
  none: new Color(BASE_TOOTH_COLOR),
};

const BASE_COLOR = new Color(BASE_TOOTH_COLOR);

function ensureColorAttribute(geometry: BufferGeometry): BufferAttribute | null {
  const position = geometry.getAttribute('position');
  if (!position) {
    return null;
  }

  const existing = geometry.getAttribute('color');
  if (
    existing instanceof BufferAttribute &&
    existing.itemSize === 3 &&
    existing.count === position.count &&
    existing.array instanceof Float32Array
  ) {
    return existing;
  }

  const colors = new BufferAttribute(new Float32Array(position.count * 3), 3);
  colors.setUsage(DynamicDrawUsage);
  geometry.setAttribute('color', colors);
  return colors;
}

/**
 * Paint a full-path envelope (one signed distance per vertex) into the
 * geometry's colours. Used by the deterministic sweep, which tracks every
 * vertex instead of the live trail's sampled subset.
 */
export function paintEnvelope(geometry: BufferGeometry, envelope: Float32Array): void {
  const colors = ensureColorAttribute(geometry);
  const position = geometry.getAttribute('position');
  if (!colors || !position) {
    return;
  }

  const array = colors.array as Float32Array;
  for (let i = 0; i < position.count; i += 1) {
    const distance = envelope[i];
    const color = Number.isFinite(distance)
      ? BAND_COLORS[classifyDistance(distance)]
      : BASE_COLOR;
    array[i * 3] = color.r;
    array[i * 3 + 1] = color.g;
    array[i * 3 + 2] = color.b;
  }

  colors.needsUpdate = true;
}

export class MotionTrail {
  readonly sampled: number;

  private readonly indices: number[];
  private readonly minDistance: Float32Array;
  private readonly probe: DistanceProbe;
  private stations = 0;

  constructor(reference: AnalysisSurface, geometry: BufferGeometry) {
    const position = geometry.getAttribute('position');
    if (!position) {
      throw new Error('Hareket izi için pozisyon verisi gerekli.');
    }

    const stride = Math.max(1, Math.floor(position.count / TARGET_SAMPLES));
    const indices: number[] = [];
    for (let i = 0; i < position.count; i += stride) {
      indices.push(i);
    }

    this.indices = indices;
    this.sampled = indices.length;
    this.minDistance = new Float32Array(indices.length).fill(Infinity);
    this.probe = createDistanceProbe(reference, TRAIL_SEARCH_MM);
  }

  /**
   * Fold one pose into the envelope. Vertices outside the search radius never
   * came close during this station and keep their previous minimum.
   */
  capture(geometry: BufferGeometry, matrixWorld: Matrix4): void {
    const position = geometry.getAttribute('position');
    if (!position) {
      return;
    }

    const point = new Vector3();

    for (let k = 0; k < this.indices.length; k += 1) {
      const index = this.indices[k];
      point.fromBufferAttribute(position, index).applyMatrix4(matrixWorld);
      const distance = this.probe.signedDistance(point);

      if (distance !== null && distance < this.minDistance[k]) {
        this.minDistance[k] = distance;
      }
    }

    this.stations += 1;
  }

  reset(): void {
    this.minDistance.fill(Infinity);
    this.stations = 0;
  }

  /** Paint the accumulated envelope into the geometry's vertex colours. */
  paint(geometry: BufferGeometry): void {
    const colors = ensureColorAttribute(geometry);
    if (!colors) {
      return;
    }

    const array = colors.array as Float32Array;
    const position = geometry.getAttribute('position');

    // Vertices that were never sampled get the base colour so the envelope is
    // not confused with the live occlusion map.
    for (let i = 0; i < position.count; i += 1) {
      array[i * 3] = BASE_COLOR.r;
      array[i * 3 + 1] = BASE_COLOR.g;
      array[i * 3 + 2] = BASE_COLOR.b;
    }

    for (let k = 0; k < this.indices.length; k += 1) {
      const distance = this.minDistance[k];
      if (!Number.isFinite(distance)) {
        continue;
      }

      const color = BAND_COLORS[classifyDistance(distance)];
      const offset = this.indices[k] * 3;
      array[offset] = color.r;
      array[offset + 1] = color.g;
      array[offset + 2] = color.b;
    }

    colors.needsUpdate = true;
  }

  getStats(): TrailStats {
    let min = Infinity;
    let collisions = 0;
    let contacts = 0;

    for (let k = 0; k < this.minDistance.length; k += 1) {
      const distance = this.minDistance[k];
      if (!Number.isFinite(distance)) {
        continue;
      }
      if (distance < min) {
        min = distance;
      }
      if (distance < 0) {
        collisions += 1;
      } else if (distance < 0.1) {
        contacts += 1;
      }
    }

    return {
      minDistance: Number.isFinite(min) ? min : null,
      collisions,
      contacts,
      stations: this.stations,
      sampled: this.sampled,
    };
  }

  /** Minimum distance recorded for one sampled vertex (debug / tests). */
  distanceAt(sampleIndex: number): number {
    return this.minDistance[sampleIndex];
  }

  /** Raw envelope, used by the headless verification. */
  getEnvelope(): Float32Array {
    return this.minDistance;
  }
}
