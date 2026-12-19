import { Matrix4, Vector3, type BufferGeometry } from 'three';
import {
  MAX_SEARCH_DISTANCE_MM,
  createDistanceProbe,
  type AnalysisSurface,
} from './occlusionAnalysis';
import type { Jaw, ProbePin } from '../types';

/**
 * Live pin measurement (phase 5).
 *
 * A pin stores a position in its own jaw's local space, so it stays glued to the
 * cusp while the articulator moves. Its distance, status and the connector to
 * the opposing arch are re-measured on every pose change instead of being
 * frozen at the moment the pin was dropped.
 */

export interface PinReading {
  id: string;
  jaw: Jaw;
  world: [number, number, number];
  distance: number | null;
  closest: [number, number, number] | null;
}

export function measurePins(
  pins: ProbePin[],
  maxilla: AnalysisSurface,
  mandible: { geometry: BufferGeometry; matrixWorld: Matrix4 },
): PinReading[] {
  if (pins.length === 0) {
    return [];
  }

  const maxillaProbe = createDistanceProbe(maxilla, MAX_SEARCH_DISTANCE_MM);
  const mandibleProbe = createDistanceProbe(
    { geometry: mandible.geometry, matrixWorld: mandible.matrixWorld },
    MAX_SEARCH_DISTANCE_MM,
  );

  const point = new Vector3();
  const closest = new Vector3();
  const maxillaPosition = maxilla.geometry.getAttribute('position');
  const mandiblePosition = mandible.geometry.getAttribute('position');

  return pins.map((pin) => {
    const position = pin.jaw === 'mandible' ? mandiblePosition : maxillaPosition;
    const index = pin.vertexIndex;

    // A pin with a vertex index follows the surface, including a grinding pass.
    if (
      position &&
      index !== null &&
      index !== undefined &&
      index >= 0 &&
      index < position.count
    ) {
      point.fromBufferAttribute(position, index);
    } else {
      point.set(pin.local[0], pin.local[1], pin.local[2]);
    }

    if (pin.jaw === 'mandible') {
      point.applyMatrix4(mandible.matrixWorld);
    }

    // A point on the mandible is measured against the maxilla, and vice versa.
    const probe = pin.jaw === 'mandible' ? maxillaProbe : mandibleProbe;
    const distance = probe.signedDistanceTo(point, closest);

    return {
      id: pin.id,
      jaw: pin.jaw,
      world: [point.x, point.y, point.z],
      distance,
      closest: distance === null ? null : [closest.x, closest.y, closest.z],
    };
  });
}

export interface WorstContact {
  vertexIndex: number;
  local: [number, number, number];
  distance: number;
}

/**
 * Find the most critical contact so a pin can be dropped without a click.
 *
 * A swept envelope is preferred because it already accounts for the whole
 * movement; without one the current pose is measured vertex by vertex.
 * Vertices outside the 2 mm search radius are skipped.
 */
export function findWorstContact(options: {
  envelope?: Float32Array | null;
  geometry: BufferGeometry;
  maxilla: AnalysisSurface;
  matrixWorld: Matrix4;
}): WorstContact | null {
  const position = options.geometry.getAttribute('position');
  if (!position) {
    return null;
  }

  const local = (index: number): [number, number, number] => [
    position.getX(index),
    position.getY(index),
    position.getZ(index),
  ];

  const envelope = options.envelope ?? null;
  if (envelope) {
    let index = -1;
    let worst = 0;
    for (let i = 0; i < envelope.length && i < position.count; i += 1) {
      const value = envelope[i];
      if (Number.isFinite(value) && value < worst) {
        worst = value;
        index = i;
      }
    }
    if (index >= 0) {
      return { vertexIndex: index, local: local(index), distance: worst };
    }
  }

  const probe = createDistanceProbe(options.maxilla, MAX_SEARCH_DISTANCE_MM);
  const world = new Vector3();
  let index = -1;
  let worst = Infinity;

  for (let i = 0; i < position.count; i += 1) {
    world.fromBufferAttribute(position, i).applyMatrix4(options.matrixWorld);
    const distance = probe.signedDistance(world);
    if (distance !== null && distance < worst) {
      worst = distance;
      index = i;
    }
  }

  if (index < 0) {
    return null;
  }

  return { vertexIndex: index, local: local(index), distance: worst };
}

/** Band label for a pin reading. */
export function describePinDistance(distance: number | null): string {
  if (distance === null) {
    return 'menzil dışı';
  }
  if (distance < 0) {
    return 'çakışma';
  }
  if (distance < 0.1) {
    return 'temas';
  }
  if (distance < 0.25) {
    return 'yakın';
  }
  if (distance < 0.5) {
    return 'açıklık';
  }
  return 'temas yok';
}
