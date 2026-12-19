import type { BufferGeometry } from 'three';

export type Jaw = 'maxilla' | 'mandible';

export interface LoadedModel {
  name: string;
  geometry: BufferGeometry;
  vertexCount: number;
  triangleCount: number;
  /** Bounding-box dimensions in millimetres. */
  sizeMm: [number, number, number];
  source: 'demo' | 'file';
}

export interface JawAppearance {
  visible: boolean;
  opacity: number;
  wireframe: boolean;
}

export type JawAppearanceMap = Record<Jaw, JawAppearance>;

export interface MandiblePose {
  /** Translation in millimetres. */
  x: number;
  y: number;
  z: number;
  /** Rotation in degrees around the model's own bounding-box centre. */
  rotX: number;
  rotY: number;
  rotZ: number;
}

export const NEUTRAL_POSE: MandiblePose = {
  x: 0,
  y: 0,
  z: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
};

export interface DemoModels {
  maxilla: LoadedModel;
  mandible: LoadedModel;
}

export type AnalysisStatus = 'idle' | 'running' | 'ready';

/** A persistent 3D distance measurement dropped by the user. */
export interface ProbePin {
  id: string;
  jaw: Jaw;
  /** Position in the jaw's local coordinates, so it follows the mandible. */
  local: [number, number, number];
  /** Nearest mesh vertex; keeps the pin glued after a virtual grinding pass. */
  vertexIndex?: number | null;
  /** Signed distance measured when the pin was dropped, mm. */
  distance: number | null;
}
