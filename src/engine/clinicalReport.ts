import type { OcclusionReport } from './occlusionAnalysis';
import type { SweepResult } from './pathSweep';
import type { GrindReport } from './occlusalAdjustment';
import type { ArticulatorParams, MotionMode } from './articulatorKinematics';
import type { LoadedModel, MandiblePose, ProbePin } from '../types';

/** Structured clinical summary written by the "Rapor (JSON)" button. */
export interface ClinicalReportInput {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  pose: MandiblePose;
  occlusion: OcclusionReport | null;
  articulator: {
    mode: MotionMode;
    params: ArticulatorParams;
    t: number;
    telemetry: {
      openingDeg: number;
      protrusionMm: number;
      lateralMm: number;
      incisalDropMm: number;
    } | null;
  };
  sweep: SweepResult | null;
  grind: GrindReport | null;
  pins: ProbePin[];
}

const round = (value: number | null | undefined, decimals = 3): number | null =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.round(value * 10 ** decimals) / 10 ** decimals;

export function buildClinicalReport(input: ClinicalReportInput): string {
  const { maxilla, mandible, pose, occlusion, articulator, sweep, grind, pins } = input;

  const report = {
    app: 'Occlusal Lab',
    phase: 4,
    generatedAt: new Date().toISOString(),
    units: 'mm',
    models: {
      maxilla: maxilla
        ? {
            name: maxilla.name,
            vertices: maxilla.vertexCount,
            triangles: maxilla.triangleCount,
            sizeMm: maxilla.sizeMm.map((value) => round(value, 2)),
            source: maxilla.source,
          }
        : null,
      mandible: mandible
        ? {
            name: mandible.name,
            vertices: mandible.vertexCount,
            triangles: mandible.triangleCount,
            sizeMm: mandible.sizeMm.map((value) => round(value, 2)),
            source: mandible.source,
          }
        : null,
    },
    pose: {
      x: round(pose.x, 3),
      y: round(pose.y, 3),
      z: round(pose.z, 3),
      rotX: round(pose.rotX, 2),
      rotY: round(pose.rotY, 2),
      rotZ: round(pose.rotZ, 2),
    },
    occlusion: occlusion
      ? {
          minSignedDistance: round(occlusion.minSignedDistance),
          durationMs: round(occlusion.durationMs, 1),
          maxilla: {
            collision: occlusion.maxilla.collision,
            contact: occlusion.maxilla.contact,
            near: occlusion.maxilla.near,
            clearance: occlusion.maxilla.clearance,
            maxPenetration: round(occlusion.maxilla.maxPenetration),
          },
          mandible: {
            collision: occlusion.mandible.collision,
            contact: occlusion.mandible.contact,
            near: occlusion.mandible.near,
            clearance: occlusion.mandible.clearance,
            maxPenetration: round(occlusion.mandible.maxPenetration),
          },
        }
      : null,
    articulator: {
      mode: articulator.mode,
      params: articulator.params,
      phase: round(articulator.t, 3),
      telemetry: articulator.telemetry
        ? {
            openingDeg: round(articulator.telemetry.openingDeg, 2),
            protrusionMm: round(articulator.telemetry.protrusionMm, 2),
            lateralMm: round(articulator.telemetry.lateralMm, 2),
            incisalDropMm: round(articulator.telemetry.incisalDropMm, 2),
          }
        : null,
    },
    pathEnvelope: sweep
      ? {
          mode: sweep.mode,
          toothGuidedDeflection: sweep.deflect,
          stations: sweep.stations.length,
          vertexCount: sweep.vertexCount,
          minDistance: round(sweep.minDistance),
          collisions: sweep.collisions,
          contacts: sweep.contacts,
          reliefStations: sweep.reliefStations,
          reliefMaxMm: round(sweep.reliefMaxMm),
          reliefMaxDeg: round(sweep.reliefMaxDeg, 2),
          durationMs: round(sweep.durationMs, 1),
          deepestRaw: round(
            sweep.stations.reduce((worst, station) => Math.min(worst, station.rawMinDistance), 0),
          ),
          perStation: sweep.stations.map((station) => ({
            t: round(station.t, 3),
            minDistance: round(station.minDistance),
            rawMinDistance: round(station.rawMinDistance),
            reliefDeg: round(station.reliefDeg, 2),
            reliefMm: round(station.reliefMm),
          })),
        }
      : null,
    adjustment: grind
      ? {
          affectedVertices: grind.affectedVertices,
          maxDepthMm: round(grind.maxDepthMm),
          meanDepthMm: round(grind.meanDepthMm),
          removedVolumeMm3: round(grind.removedVolumeMm3, 2),
          residual: {
            minDistance: round(grind.residual.minDistance),
            collisions: grind.residual.collisions,
          },
        }
      : null,
    probes: pins.map((pin) => ({
      jaw: pin.jaw,
      local: pin.local.map((value) => round(value, 3)),
      distance: round(pin.distance),
    })),
  };

  return JSON.stringify(report, null, 2);
}
