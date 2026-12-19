import {
  Euler,
  MathUtils,
  Matrix4,
  Vector3,
  type BufferGeometry,
} from 'three';
import type { MandiblePose } from '../types';

/** Parameter order used by the solver: x, y, z (mm), rx, ry, rz (degrees). */
export type PoseVector = [number, number, number, number, number, number];

export const POSE_AXIS_NAMES = ['x', 'y', 'z', 'rotX', 'rotY', 'rotZ'] as const;

export function getGeometryPivot(geometry: BufferGeometry): Vector3 {
  geometry.computeBoundingBox();
  return geometry.boundingBox?.getCenter(new Vector3()) ?? new Vector3();
}

/**
 * Rigid transform of the mandible mesh: rotate about the geometry centre, then
 * translate. The solver and the renderer both build the matrix here so the
 * optimised pose is exactly the pose that gets drawn.
 */
export function buildMandibleMatrix(
  geometry: BufferGeometry,
  pose: MandiblePose,
): Matrix4 {
  const pivot = getGeometryPivot(geometry);
  const rotation = new Matrix4().makeRotationFromEuler(
    new Euler(
      MathUtils.degToRad(pose.rotX),
      MathUtils.degToRad(pose.rotY),
      MathUtils.degToRad(pose.rotZ),
      'XYZ',
    ),
  );

  const matrix = new Matrix4().makeTranslation(
    pivot.x + pose.x,
    pivot.y + pose.y,
    pivot.z + pose.z,
  );
  matrix.multiply(rotation);
  matrix.multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));

  return matrix;
}

export function poseToVector(pose: MandiblePose): PoseVector {
  return [pose.x, pose.y, pose.z, pose.rotX, pose.rotY, pose.rotZ];
}

export function vectorToPose(values: PoseVector): MandiblePose {
  return {
    x: values[0],
    y: values[1],
    z: values[2],
    rotX: values[3],
    rotY: values[4],
    rotZ: values[5],
  };
}

export function roundPose(pose: MandiblePose): MandiblePose {
  const round = (value: number, decimals: number) => {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
  };

  return {
    x: round(pose.x, 3),
    y: round(pose.y, 3),
    z: round(pose.z, 3),
    rotX: round(pose.rotX, 2),
    rotY: round(pose.rotY, 2),
    rotZ: round(pose.rotZ, 2),
  };
}
