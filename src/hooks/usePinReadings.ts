import { useEffect, useMemo, useState } from 'react';
import { Matrix4 } from 'three';
import { buildMandibleMatrix } from '../engine/mandibleTransform';
import { measurePins, type PinReading } from '../engine/probePins';
import type { LoadedModel, MandiblePose, ProbePin } from '../types';

const IDENTITY = new Matrix4();

/**
 * Re-measure every pin against the opposing arch whenever the pose or the mesh
 * changes. Debounced so a 60 fps playback does not run five BVH queries per
 * frame, but short enough that the number visibly tracks the movement.
 */
export function usePinReadings({
  maxilla,
  mandible,
  pose,
  pins,
  meshVersion,
}: {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  pose: MandiblePose;
  pins: ProbePin[];
  meshVersion: number;
}): PinReading[] {
  const [readings, setReadings] = useState<PinReading[]>([]);

  const signature = useMemo(
    () =>
      `${pins.map((pin) => `${pin.id}:${pin.jaw}:${pin.local.join(',')}`).join('|')}#${pose.x.toFixed(2)},${pose.y.toFixed(2)},${pose.z.toFixed(2)},${pose.rotX.toFixed(1)},${pose.rotY.toFixed(1)},${pose.rotZ.toFixed(1)}#${meshVersion}`,
    [meshVersion, pins, pose],
  );

  useEffect(() => {
    if (!maxilla || !mandible || pins.length === 0) {
      setReadings((current) => (current.length === 0 ? current : []));
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }
      const next = measurePins(
        pins,
        { geometry: maxilla.geometry, matrixWorld: IDENTITY },
        { geometry: mandible.geometry, matrixWorld: buildMandibleMatrix(mandible.geometry, pose) },
      );
      setReadings(next);
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [maxilla, mandible, pins, pose, signature]);

  return readings;
}
