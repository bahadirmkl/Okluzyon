import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { prepareGeometry } from './occlusionAnalysis';
import type { DemoModels, LoadedModel } from '../types';

/**
 * Anatomical demo arches.
 *
 * The surface is a U-shaped dental arch swept in (s, u) space:
 *   s ∈ [-1, 1]   mesio-distal position along the arch (0 = midline incisors)
 *   u ∈ [-1, 1]   bucco-lingual position inside the occlusal table (+1 buccal)
 *
 * Cusps are placed per tooth (incisors, canines, premolars, molars). The upper
 * arch is the *interdigitating* copy of the lower one: its cusp tips are
 * shifted by half a cusp pitch, so every upper cusp descends into a lower
 * fossa and every lower cusp rises into an upper fossa. This produces one
 * sharply defined maximum intercuspation (MIP) that pins the bucco-lingual
 * position - the periodic sheet of phase 2 had none.
 */

const ARCH = {
  halfWidth: 17,
  depth: 26,
  sSegments: 256,
  uSegments: 44,
} as const;

/**
 * Per-tooth interlocking phase, in normalised bucco-lingual units.
 *
 * The upper cusps sit half a cusp pitch away from the lower ones, but that
 * pitch differs slightly from tooth to tooth. A perfectly uniform half-pitch
 * would make the arch self-similar: shifting or tilting the mandible by one
 * pitch would find an equally good set of contacts, so the MIP would not be a
 * unique minimum. Distinct phases make the correct pose the only one where
 * every tooth is simultaneously seated.
 */
const TOOTH_INTERLOCK_SHIFT = [0.62, 0.5, 0.6, 0.68, 0.54, 0.61, 0.5, 0.66] as const;

/** Gap between the two arches at the tightest occlusion point, in mm. */
const MIP_CLEARANCE = 0.02;


/** Mesio-distal extent of each tooth per quadrant, as a fraction of |s|. */
const TOOTH_EDGES = [0, 0.078, 0.152, 0.226, 0.312, 0.402, 0.522, 0.678, 1] as const;

interface Cusp {
  /** Mesio-distal position inside the tooth, 0 = mesial, 1 = distal. */
  ls: number;
  /** Bucco-lingual position, -1 lingual, +1 buccal. */
  u: number;
  /** Cusp height in mm. */
  h: number;
  rs: number;
  ru: number;
}

function molarCusps(scale: number): Cusp[] {
  return [
    { ls: 0.3, u: 0.62, h: 1.3 * scale, rs: 0.5, ru: 0.5 },
    { ls: 0.74, u: 0.64, h: 1.28 * scale, rs: 0.46, ru: 0.46 },
    { ls: 0.3, u: -0.55, h: 1.27 * scale, rs: 0.5, ru: 0.5 },
    { ls: 0.74, u: -0.58, h: 1.3 * scale, rs: 0.46, ru: 0.46 },
  ];
}

/**
 * Cusp heights are kept within a few hundredths of a millimetre: the *positions*
 * carry the interlocking (and therefore the unique MIP), while near-equal
 * heights let every posterior tooth reach the contact band at the same time.
 */
const CUSP_TABLE: Cusp[][] = [
  // 0 · central incisor — low incisal ridge, wide bucco-lingually
  [{ ls: 0.5, u: 0.24, h: 1.24, rs: 0.9, ru: 0.95 }],
  // 1 · lateral incisor
  [{ ls: 0.5, u: 0.2, h: 1.26, rs: 0.82, ru: 0.9 }],
  // 2 · canine — single dominant cusp
  [
    { ls: 0.5, u: 0.18, h: 1.32, rs: 0.72, ru: 0.7 },
    { ls: 0.62, u: -0.42, h: 1.2, rs: 0.46, ru: 0.46 },
  ],
  // 3 · first premolar
  [
    { ls: 0.44, u: 0.58, h: 1.3, rs: 0.68, ru: 0.6 },
    { ls: 0.56, u: -0.48, h: 1.26, rs: 0.62, ru: 0.55 },
  ],
  // 4 · second premolar
  [
    { ls: 0.5, u: 0.6, h: 1.28, rs: 0.7, ru: 0.62 },
    { ls: 0.52, u: -0.5, h: 1.3, rs: 0.62, ru: 0.58 },
  ],
  // 5 · first molar
  molarCusps(1),
  // 6 · second molar
  molarCusps(0.99),
  // 7 · third molar
  molarCusps(0.97),
];

/** A point on the arch centre line plus its outward (buccal) direction. */
interface ArchFrame {
  x: number;
  z: number;
  nx: number;
  nz: number;
}

/** Parabolic U-shaped arch: midline incisors at -Z, distal ends at +Z. */
function archFrame(s: number): ArchFrame {
  const x = ARCH.halfWidth * Math.sin((Math.PI / 2) * s);
  const z = -ARCH.depth / 2 + ARCH.depth * s * s;

  const dx = ARCH.halfWidth * (Math.PI / 2) * Math.cos((Math.PI / 2) * s);
  const dz = 2 * ARCH.depth * s;
  const length = Math.hypot(dx, dz) || 1;

  // Rotate the tangent by -90° so the normal points away from the arch centre.
  return { x, z, nx: dz / length, nz: -dx / length };
}

/** Occlusal table half width: narrow incisors, wide molars. */
function bandHalfWidth(s: number): number {
  return 2.55 + 2.05 * Math.abs(s) ** 1.35;
}

/** Curve of Spee: the posterior teeth sit slightly higher than the incisors. */
function ridgeHeight(s: number): number {
  return 0.5 * s * s;
}

/**
 * Cusp relief at a given arch position, in mm. Deterministic and mirrored
 * across the midline (symmetric use of |s|).
 */
function toothIndex(absS: number): number {
  let tooth = 0;
  while (tooth < TOOTH_EDGES.length - 2 && absS > TOOTH_EDGES[tooth + 1]) {
    tooth += 1;
  }
  return tooth;
}

function cuspRelief(absS: number, u: number, interlocking = false): number {
  const tooth = toothIndex(absS);
  const start = TOOTH_EDGES[tooth];
  const end = TOOTH_EDGES[tooth + 1];
  const local = (Math.min(absS, 0.9999) - start) / (end - start);
  const shiftedU = interlocking ? u + TOOTH_INTERLOCK_SHIFT[tooth] : u;

  let height = 0;
  for (const cusp of CUSP_TABLE[tooth]) {
    const ds = (local - cusp.ls) / cusp.rs;
    const du = (shiftedU - cusp.u) / cusp.ru;
    const q = Math.sqrt(ds * ds + du * du);
    if (q < 1) {
      // Rounded (paraboloid) cusp: flat at the tip, steep at the shoulder.
      height += cusp.h * (1 - q * q);
    }
  }

  // Deliberately no plateau: flat facets would let the arches slide along each
  // other without any interference, and the MIP would stop being a unique
  // minimum in the bucco-lingual direction.
  return height;
}

/**
 * Largest value of `lowerRelief + upperRelief` inside each tooth. The upper
 * arch is lifted by that amount per tooth, so every tooth seats at
 * MIP_CLEARANCE at its own tightest spot instead of only the single best
 * matching tooth doing so. Vertical offsets differ by a few hundredths of a
 * millimetre, so the result is still a smooth occlusal plane.
 */
function measureToothInterlocks(): number[] {
  return TOOTH_EDGES.slice(0, -1).map((start, tooth) => {
    const end = TOOTH_EDGES[tooth + 1];
    let peak = 0;

    for (let i = 0; i <= 40; i += 1) {
      const absS = start + ((end - start) * i) / 40;
      for (let j = -60; j <= 60; j += 1) {
        const u = j / 50;
        const sum = cuspRelief(absS, u) + cuspRelief(absS, u, true);
        if (sum > peak) {
          peak = sum;
        }
      }
    }

    return peak;
  });
}

interface ArchOptions {
  bandScale: number;
  heightAt: (absS: number, u: number, s: number) => number;
  facingUp: boolean;
}

function buildArchGeometry({
  bandScale,
  heightAt,
  facingUp,
}: ArchOptions): BufferGeometry {
  const columns = ARCH.uSegments + 1;
  const rows = ARCH.sSegments + 1;
  const positions = new Float32Array(columns * rows * 3);

  for (let j = 0; j < rows; j += 1) {
    const s = -1 + (j / ARCH.sSegments) * 2;
    const frame = archFrame(s);
    const half = bandHalfWidth(s) * bandScale;

    for (let i = 0; i < columns; i += 1) {
      const u = -1 + (i / ARCH.uSegments) * 2;
      const offset = (j * columns + i) * 3;
      const lateral = u * half;

      positions[offset] = frame.x + frame.nx * lateral;
      positions[offset + 1] = heightAt(Math.abs(s), u, s);
      positions[offset + 2] = frame.z + frame.nz * lateral;
    }
  }

  const indices: number[] = [];

  for (let j = 0; j < ARCH.sSegments; j += 1) {
    for (let i = 0; i < ARCH.uSegments; i += 1) {
      const a = j * columns + i;
      const b = (j + 1) * columns + i;
      const c = a + 1;
      const d = b + 1;

      if (facingUp) {
        indices.push(a, b, c, c, b, d);
      } else {
        indices.push(a, c, b, c, d, b);
      }
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  // Pass a plain array: three wraps it in a BufferAttribute and picks the
  // correct typed array. A raw Uint32Array is stored as-is and breaks BVH
  // construction.
  geometry.setIndex(indices);
  return geometry;
}

function toModel(name: string, geometry: BufferGeometry): LoadedModel {
  prepareGeometry(geometry);
  const boundingBox = geometry.boundingBox;
  const size = boundingBox ? boundingBox.getSize(new Vector3()) : new Vector3();
  const index = geometry.getIndex();
  const positionCount = geometry.getAttribute('position').count;

  return {
    name,
    geometry,
    vertexCount: positionCount,
    triangleCount: Math.round((index ? index.count : positionCount) / 3),
    sizeMm: [size.x, size.y, size.z],
    source: 'demo',
  };
}

export function createDemoModels(): DemoModels {
  const interlock = measureToothInterlocks();

  const mandibleGeometry = buildArchGeometry({
    bandScale: 1,
    facingUp: true,
    heightAt: (absS, u, s) => ridgeHeight(s) + cuspRelief(absS, u),
  });

  const maxillaGeometry = buildArchGeometry({
    // Exactly the same occlusal table: any width difference would shift the
    // interlocking pattern in world space and make the MIP itself interfere.
    bandScale: 1,
    facingUp: false,
    heightAt: (absS, u, s) =>
      ridgeHeight(s) +
      interlock[toothIndex(absS)] +
      MIP_CLEARANCE -
      cuspRelief(absS, u, true),
  });

  return {
    maxilla: toModel('Maksilla · Demo Ark', maxillaGeometry),
    mandible: toModel('Mandibula · Demo Ark', mandibleGeometry),
  };
}
