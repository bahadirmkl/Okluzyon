import { Euler, MathUtils, Matrix4, Vector3, type Box3 } from 'three';
import type { MandiblePose } from '../types';

/**
 * Digital articulator kinematics (phase 3).
 *
 * The mandible is no longer rotated about its own centre: every motion is
 * expressed in the temporomandibular joint, using an intercondylar hinge axis,
 * the sagittal condylar path (condylar guidance) and the Bennett angle. The
 * resulting rigid transform is then converted into the 6-DoF pose used by the
 * renderer and by the auto-occlusion solver.
 *
 * Axis convention of the model: +X is the patient's right, +Y is up (occlusal
 * direction, the maxilla is above) and -Z is anterior (the midline incisors).
 */

export type MotionMode =
  | 'open'
  | 'protrusion'
  | 'right-lateral'
  | 'left-lateral'
  | 'chewing';

export interface MotionModeMeta {
  id: MotionMode;
  label: string;
  short: string;
  hint: string;
}

export const MOTION_MODES: MotionModeMeta[] = [
  {
    id: 'open',
    label: 'Açma-Kapama',
    short: 'Aç-Kapa',
    hint: 'İnterkondiler menteşe ekseni etrafında rotasyon, geniş açılışta hafif kondil translasyonu',
  },
  {
    id: 'protrusion',
    label: 'Protrüzyon',
    short: 'Protrüzyon',
    hint: 'İki kondil kondil yolu eğimi boyunca öne ve aşağı kayar',
  },
  {
    id: 'right-lateral',
    label: 'Sağ Lateral',
    short: 'Sağ Lat.',
    hint: 'Sağ kondil çalışan taraf olarak pivot; sol kondil Bennett açısıyla öne-aşağı-içe',
  },
  {
    id: 'left-lateral',
    label: 'Sol Lateral',
    short: 'Sol Lat.',
    hint: 'Sol kondil pivot; sağ kondil Bennett açısıyla öne-aşağı-içe',
  },
  {
    id: 'chewing',
    label: 'Çiğneme',
    short: 'Çiğneme',
    hint: 'Gözyaşı damlası yörüngesinde kapalı çiğneme döngüsü',
  },
];

/** Condyle reference frame, expressed in the model's rest coordinates. */
export interface CondyleGeometry {
  /** Patient's right condyle (+X). Working side of a right laterotrusion. */
  right: Vector3;
  /** Patient's left condyle (-X). */
  left: Vector3;
  /** Mid-point of the intercondylar hinge axis. */
  hingeCenter: Vector3;
  /** Incisal point (midline, anterior-most occlusal edge). */
  incisal: Vector3;
  /** Perpendicular distance from the incisal point to the hinge axis, in mm. */
  incisalRadius: number;
  /** Intercondylar distance in mm. */
  intercondylar: number;
}

export interface ArticulatorParams {
  /** Sagittal condylar guidance angle, degrees (15 – 50). */
  condylarGuidance: number;
  /** Bennett angle, degrees (5 – 30). */
  bennett: number;
  /** Anterior (incisal) guidance angle, degrees (0 – 60). */
  incisalGuidance: number;
  /** Maximum excursion in mm (protrusion / lateral / chewing). */
  excursion: number;
  /** Maximum hinge opening, degrees. */
  maxOpening: number;
}

export const DEFAULT_ARTICULATOR_PARAMS: ArticulatorParams = {
  condylarGuidance: 30,
  bennett: 15,
  incisalGuidance: 35,
  excursion: 6,
  maxOpening: 18,
};

/**
 * Anatomical condyle placement derived from the occlusal model:
 * the intercondylar width is ~1.75× the arch width, the hinge axis sits half an
 * arch depth above the occlusal plane and about one arch depth behind the
 * terminal molars (Bonwill triangle proportions).
 */
export function deriveCondyleGeometry(bounds: Box3): CondyleGeometry {
  const size = bounds.getSize(new Vector3());
  const center = bounds.getCenter(new Vector3());

  const halfSpan = Math.max(size.x * 0.875, 12);
  const y = bounds.max.y + Math.max(size.z * 0.52, 6);
  const z = bounds.max.z + Math.max(size.z * 1.15, 12);

  const right = new Vector3(center.x + halfSpan, y, z);
  const left = new Vector3(center.x - halfSpan, y, z);
  const hingeCenter = right.clone().add(left).multiplyScalar(0.5);
  const incisal = new Vector3(center.x, bounds.max.y, bounds.min.z);

  // The hinge axis runs along X, so the perpendicular distance is measured in
  // the YZ plane.
  const incisalRadius = Math.max(
    Math.hypot(incisal.y - hingeCenter.y, incisal.z - hingeCenter.z),
    10,
  );

  return {
    right,
    left,
    hingeCenter,
    incisal,
    incisalRadius,
    intercondylar: right.distanceTo(left),
  };
}

/** One instantaneous state of the articulator, before it becomes a pose. */
export interface MotionDescriptor {
  /** Hinge rotation about the intercondylar axis, radians (0 = MIP). */
  opening: number;
  /** Anterior condylar translation, mm. */
  protrusion: number;
  /** Lateral excursion, mm (+ right, - left). */
  lateral: number;
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

function smoothStep(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

function degreesToRadians(value: number): number {
  return (value * Math.PI) / 180;
}

/** Catmull-Rom through a closed loop of (lateral, opening) waypoints. */
const CHEW_LOOP: [number, number][] = [
  [0, 0],
  [0.72, 0.1],
  [0.96, 0.52],
  [0.62, 0.9],
  [0.12, 1],
  [-0.14, 0.62],
  [-0.1, 0.2],
];

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Point on the teardrop chewing path, both components normalised to 0 – 1. */
export function chewLoopAt(t: number): { lateral: number; opening: number } {
  const count = CHEW_LOOP.length;
  const phase = ((t % 1) + 1) % 1;
  const scaled = phase * count;
  const index = Math.floor(scaled);
  const local = scaled - index;

  const pick = (offset: number) => CHEW_LOOP[(index + offset + count) % count];

  const p0 = pick(-1);
  const p1 = pick(0);
  const p2 = pick(1);
  const p3 = pick(2);

  return {
    lateral: catmullRom(p0[0], p1[0], p2[0], p3[0], local),
    opening: Math.max(0, catmullRom(p0[1], p1[1], p2[1], p3[1], local)),
  };
}

/**
 * Convert a motion mode and a phase (0 – 1) into the instantaneous articulator
 * state. Every mode starts at maximum intercuspation (t = 0) and returns to it
 * for the cyclic modes.
 */
export function sampleMotion(
  mode: MotionMode,
  t: number,
  params: ArticulatorParams,
  condyles: CondyleGeometry,
): MotionDescriptor {
  const eased = smoothStep(t);
  const condylarRadians = degreesToRadians(params.condylarGuidance);
  const incisalRadians = degreesToRadians(params.incisalGuidance);

  /** Extra hinge opening needed for the incisal point to follow its guidance. */
  const extraOpening = (dropMm: number) => Math.max(0, dropMm) / condyles.incisalRadius;

  switch (mode) {
    case 'open': {
      const opening = degreesToRadians(params.maxOpening * eased);
      // Beyond the pure hinge range the condyles translate anteriorly.
      const protrusion = params.excursion * 0.16 * eased * eased;
      return { opening, protrusion, lateral: 0 };
    }

    case 'protrusion': {
      const protrusion = params.excursion * eased;
      const condylarDrop = protrusion * Math.tan(condylarRadians);
      const incisalDrop = protrusion * Math.tan(incisalRadians);
      return {
        opening: extraOpening(incisalDrop - condylarDrop),
        protrusion,
        lateral: 0,
      };
    }

    case 'right-lateral':
    case 'left-lateral': {
      const direction = mode === 'right-lateral' ? 1 : -1;
      const lateral = params.excursion * eased * direction;
      const travel = Math.abs(lateral);
      // The working condyle does not descend, so the opening has to come from
      // hinge rotation. A sagittal anterior guidance angle overstates the drop
      // in the frontal plane, so just over half of it is used here: enough
      // disclusion for the movement to look clinical, shallow enough to keep
      // real cusp interferences along the path.
      const opening = extraOpening(travel * Math.tan(incisalRadians) * 0.55);
      return { opening, protrusion: 0, lateral };
    }

    case 'chewing': {
      const loop = chewLoopAt(t);
      return {
        opening: degreesToRadians(params.maxOpening * loop.opening),
        protrusion: params.excursion * 0.22 * loop.opening,
        lateral: params.excursion * loop.lateral,
      };
    }
  }
}

/** A rotation of `angle` radians about an axis through `point`. */
function rotationAboutPoint(
  axis: Vector3,
  angle: number,
  point: Vector3,
): Matrix4 {
  const rotation = new Matrix4().makeRotationAxis(axis, angle);
  return new Matrix4()
    .makeTranslation(point.x, point.y, point.z)
    .multiply(rotation)
    .multiply(new Matrix4().makeTranslation(-point.x, -point.y, -point.z));
}

const HINGE_AXIS = new Vector3(1, 0, 0);
const VERTICAL_AXIS = new Vector3(0, 1, 0);

/** Unit vector of the intercondylar hinge axis (patient right → left). */
export function hingeAxisVector(condyles: CondyleGeometry): Vector3 {
  const axis = new Vector3().subVectors(condyles.right, condyles.left).normalize();
  return axis.lengthSq() < 0.5 ? axis.copy(HINGE_AXIS) : axis;
}

/**
 * Pure hinge rotation about the intercondylar axis. Positive angles open the
 * jaw (the chin moves down and back), matching `sampleMotion`'s convention, so
 * adding relief is a simple left-multiply.
 */
export function hingeMatrix(openingRadians: number, condyles: CondyleGeometry): Matrix4 {
  return rotationAboutPoint(hingeAxisVector(condyles), -openingRadians, condyles.hingeCenter);
}

/**
 * World matrix of the mandible for one articulator state.
 *
 *  1. hinge rotation about the intercondylar axis (both condyles stay put),
 *  2. yaw about the vertical axis through the working condyle (Bennett
 *     movement: the balancing condyle swings forward),
 *  3. whole-body translation: sagittal condylar path, medial Bennett shift.
 */
export function motionMatrix(
  motion: MotionDescriptor,
  params: ArticulatorParams,
  condyles: CondyleGeometry,
): Matrix4 {
  // A negative angle about +X drops the chin: the anterior segment is at -Z.
  const hinge = hingeMatrix(motion.opening, condyles);

  const working = motion.lateral >= 0 ? condyles.right : condyles.left;
  const yawAngle = condyles.intercondylar > 1e-6 ? -motion.lateral / condyles.intercondylar : 0;
  const yawPoint = new Vector3(working.x, condyles.hingeCenter.y, working.z);
  const yaw = rotationAboutPoint(VERTICAL_AXIS, yawAngle, yawPoint);

  const pathDrop =
    motion.protrusion * Math.tan(degreesToRadians(params.condylarGuidance));
  const bennettShift =
    Math.sign(motion.lateral) *
    Math.abs(motion.lateral) *
    Math.tan(degreesToRadians(params.bennett));

  const translation = new Matrix4().makeTranslation(
    bennettShift,
    -pathDrop,
    -motion.protrusion,
  );

  return translation.multiply(yaw).multiply(hinge);
}

/**
 * Express a world matrix as the 6-DoF pose used by the renderer: rotation about
 * the geometry centre plus a translation.
 */
export function matrixToPose(matrix: Matrix4, pivot: Vector3): MandiblePose {
  const rotation = new Matrix4().extractRotation(matrix);
  const origin = new Vector3().setFromMatrixPosition(matrix);

  // T(pivot + p) · R · T(-pivot) = R·x + origin
  //   → p = origin + R·pivot - pivot
  const translation = pivot.clone().applyMatrix4(rotation).sub(pivot).add(origin);

  const euler = new Euler().setFromRotationMatrix(rotation, 'XYZ');

  return {
    x: translation.x,
    y: translation.y,
    z: translation.z,
    rotX: MathUtils.radToDeg(euler.x),
    rotY: MathUtils.radToDeg(euler.y),
    rotZ: MathUtils.radToDeg(euler.z),
  };
}

/** Full pipeline: mode + phase → mandible pose. */
export function poseAt(
  mode: MotionMode,
  t: number,
  params: ArticulatorParams,
  condyles: CondyleGeometry,
  pivot: Vector3,
): MandiblePose {
  return matrixToPose(
    motionMatrix(sampleMotion(mode, t, params, condyles), params, condyles),
    pivot,
  );
}

/** World position of both condyles for a pose (used by the helper gizmo). */
export function condylePositions(
  poseMatrix: Matrix4,
  condyles: CondyleGeometry,
): { right: Vector3; left: Vector3 } {
  return {
    right: condyles.right.clone().applyMatrix4(poseMatrix),
    left: condyles.left.clone().applyMatrix4(poseMatrix),
  };
}

export interface MotionTelemetry {
  /** Hinge opening in degrees. */
  openingDeg: number;
  /** Anterior translation of the condyles, mm. */
  protrusionMm: number;
  /** Lateral excursion, mm (+ right). */
  lateralMm: number;
  /** Vertical travel of the incisal point relative to MIP, mm (negative = down). */
  incisalDropMm: number;
  /** Travel of the balancing condyle, mm. */
  condyleTravelMm: number;
}

/** Live numbers for the articulator panel. */
export function motionTelemetry(
  mode: MotionMode,
  t: number,
  params: ArticulatorParams,
  condyles: CondyleGeometry,
): MotionTelemetry {
  const motion = sampleMotion(mode, t, params, condyles);
  const matrix = motionMatrix(motion, params, condyles);
  const incisal = condyles.incisal.clone().applyMatrix4(matrix);
  const positions = condylePositions(matrix, condyles);
  const balancing = motion.lateral >= 0 ? positions.left : positions.right;

  return {
    openingDeg: MathUtils.radToDeg(motion.opening),
    protrusionMm: motion.protrusion,
    lateralMm: motion.lateral,
    incisalDropMm: incisal.y - condyles.incisal.y,
    condyleTravelMm: Math.abs(Math.sqrt(
      (balancing.x - (motion.lateral >= 0 ? condyles.left.x : condyles.right.x)) ** 2 +
        (balancing.y - condyles.hingeCenter.y) ** 2 +
        (balancing.z - condyles.hingeCenter.z) ** 2,
    )),
  };
}

/** Condylar paths for the helper gizmo. */
export function condylarPaths(
  mode: MotionMode,
  params: ArticulatorParams,
  condyles: CondyleGeometry,
  samples = 32,
): { right: Vector3[]; left: Vector3[] } {
  const right: Vector3[] = [];
  const left: Vector3[] = [];

  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const matrix = motionMatrix(sampleMotion(mode, t, params, condyles), params, condyles);
    const positions = condylePositions(matrix, condyles);
    right.push(positions.right);
    left.push(positions.left);
  }

  return { right, left };
}
