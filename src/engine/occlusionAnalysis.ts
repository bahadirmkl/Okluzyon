import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Matrix3,
  Matrix4,
  Triangle,
  Vector3,
  type Box3,
} from 'three';
import {
  MeshBVH,
  type ExtendedTriangle,
} from 'three-mesh-bvh';

/**
 * Occlusal distance thresholds, in millimetres.
 *
 * signed distance < 0 .......... interpenetration (collision)
 * 0.00 – 0.10 mm ............... contact
 * 0.10 – 0.25 mm ............... near contact
 * 0.25 – 0.50 mm ............... light clearance
 * > 0.50 mm .................... no contact
 */
export const OCCLUSION_THRESHOLDS = {
  collision: 0,
  contact: 0.1,
  near: 0.25,
  clearance: 0.5,
} as const;

export type OcclusionBand = 'collision' | 'contact' | 'near' | 'clearance' | 'none';

export const BASE_TOOTH_COLOR = '#e2e8f0';

export const OCCLUSION_COLORS: Record<OcclusionBand, string> = {
  collision: '#ef4444',
  contact: '#f97316',
  near: '#eab308',
  clearance: '#38bdf8',
  none: BASE_TOOTH_COLOR,
};

const BAND_COLORS: Record<OcclusionBand, Color> = {
  collision: new Color(OCCLUSION_COLORS.collision),
  contact: new Color(OCCLUSION_COLORS.contact),
  near: new Color(OCCLUSION_COLORS.near),
  clearance: new Color(OCCLUSION_COLORS.clearance),
  none: new Color(OCCLUSION_COLORS.none),
};

/**
 * Maximum distance searched around each vertex. Vertices farther than this
 * from the opposing surface are painted with the default tooth colour and
 * skip the (more expensive) normal-direction sign test.
 */
export const MAX_SEARCH_DISTANCE_MM = 2;

/** A geometry plus its current world transform. */
export interface AnalysisSurface {
  geometry: BufferGeometry;
  matrixWorld: Matrix4;
}

export interface SurfaceOcclusionStats {
  /** Vertices belonging to this surface that were evaluated. */
  vertices: number;
  collision: number;
  contact: number;
  near: number;
  clearance: number;
  none: number;
  /** Smallest signed distance found, in mm. Infinity when nothing was in range. */
  minDistance: number;
  /** Largest penetration depth (positive magnitude), in mm. */
  maxPenetration: number;
}

export interface OcclusionReport {
  maxilla: SurfaceOcclusionStats;
  mandible: SurfaceOcclusionStats;
  /** Smallest signed distance across both surfaces, or null when out of range. */
  minSignedDistance: number | null;
  durationMs: number;
  vertexCount: number;
}

const bvhCache = new WeakMap<BufferGeometry, MeshBVH>();

/**
 * A closest point is only trusted for the inside/outside test when it lies
 * strictly inside its triangle. On an edge or vertex the offset vector is not
 * parallel to the face normal, so the sign would be meaningless - which is
 * exactly what happens along the open rim of an intraoral scan. Such vertices
 * are reported as outside (positive distance).
 */
const INTERIOR_EPSILON = 1e-4;

/** Build (or reuse) a BVH for a geometry. The tree is cached per geometry. */
export function buildBoundsTree(geometry: BufferGeometry): MeshBVH {
  const cached = bvhCache.get(geometry);
  if (cached) {
    return cached;
  }

  geometry.computeBoundingBox();
  const boundsTree = new MeshBVH(geometry, { targetLeafSize: 10 });
  bvhCache.set(geometry, boundsTree);
  return boundsTree;
}

export function classifyDistance(signedMm: number): OcclusionBand {
  if (signedMm < OCCLUSION_THRESHOLDS.collision) {
    return 'collision';
  }
  if (signedMm < OCCLUSION_THRESHOLDS.contact) {
    return 'contact';
  }
  if (signedMm < OCCLUSION_THRESHOLDS.near) {
    return 'near';
  }
  if (signedMm < OCCLUSION_THRESHOLDS.clearance) {
    return 'clearance';
  }
  return 'none';
}

function ensureColorAttribute(geometry: BufferGeometry): BufferAttribute {
  const position = geometry.getAttribute('position');
  if (!position) {
    throw new Error('Geometri "position" attribute içermiyor.');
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

function fillColor(attribute: BufferAttribute, color: Color): void {
  const array = attribute.array as Float32Array;
  for (let i = 0; i < array.length; i += 3) {
    array[i] = color.r;
    array[i + 1] = color.g;
    array[i + 2] = color.b;
  }
  attribute.needsUpdate = true;
}

/**
 * Ensure a geometry has normals, bounds and a vertex-colour attribute.
 * Every mesh must go through this before it enters the scene.
 */
export function prepareGeometry(geometry: BufferGeometry): BufferGeometry {
  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }
  if (!geometry.getAttribute('position')) {
    throw new Error('Geometri "position" attribute içermiyor.');
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const colors = ensureColorAttribute(geometry);
  fillColor(colors, BAND_COLORS.none);

  return geometry;
}

/** Restore the default tooth colour on every vertex. */
export function resetOcclusionColors(
  geometry: BufferGeometry,
  color: string = BASE_TOOTH_COLOR,
): void {
  if (!geometry.getAttribute('position')) {
    return;
  }
  const colors = ensureColorAttribute(geometry);
  fillColor(colors, new Color(color));
}

interface ProbeCallbacks {
  intersectsBounds: (box: Box3) => boolean;
  boundsTraverseOrder: (box: Box3) => number;
  intersectsTriangle: (triangle: ExtendedTriangle, triangleIndex: number) => boolean;
}

/**
 * One vertex-to-surface probe. All vectors are allocated once and reused for
 * every vertex, and the BVH traversal callback object is created once, so the
 * hot loop performs no heap allocations.
 */
export interface DistanceProbe {
  /** Signed distance to the reference surface, or null outside the search radius. */
  signedDistance(worldPoint: Vector3): number | null;
  /**
   * Same query, but also writes the closest point on the reference surface into
   * `out` (world space). Used by the 3D probe to draw its connector line.
   */
  signedDistanceTo(worldPoint: Vector3, out: Vector3): number | null;
}

class SurfaceProbe implements DistanceProbe {
  private readonly bvh: MeshBVH;
  private readonly referenceMatrix = new Matrix4();
  private readonly inverseReference = new Matrix4();
  private readonly referenceNormalMatrix = new Matrix3();
  private readonly referenceBounds: Box3;
  private readonly maxDistanceSq: number;

  private readonly queryPoint = new Vector3();
  private readonly trianglePoint = new Vector3();
  private readonly bestPoint = new Vector3();
  private readonly bestNormal = new Vector3();
  private readonly bestBarycoord = new Vector3();
  private readonly closestWorld = new Vector3();
  private bestDistanceSq = Infinity;
  private found = false;

  private readonly callbacks: ProbeCallbacks;

  constructor(reference: AnalysisSurface, maxDistance: number) {
    this.bvh = buildBoundsTree(reference.geometry);
    this.maxDistanceSq = maxDistance * maxDistance;

    this.referenceMatrix.copy(reference.matrixWorld);
    this.inverseReference.copy(reference.matrixWorld).invert();
    this.referenceNormalMatrix.getNormalMatrix(reference.matrixWorld);

    const box = reference.geometry.boundingBox;
    if (!box) {
      reference.geometry.computeBoundingBox();
    }
    this.referenceBounds = reference.geometry.boundingBox!.clone();
    this.referenceBounds.applyMatrix4(reference.matrixWorld);
    this.referenceBounds.expandByScalar(maxDistance);

    this.callbacks = {
      intersectsBounds: (boxToTest) => {
        if (this.bestDistanceSq <= 0) {
          return false;
        }
        return boxToTest.distanceToPoint(this.queryPoint) ** 2 < this.bestDistanceSq;
      },
      boundsTraverseOrder: (boxToTest) =>
        boxToTest.distanceToPoint(this.queryPoint),
      intersectsTriangle: (triangle) => {
        triangle.closestPointToPoint(this.queryPoint, this.trianglePoint);
        const distanceSq = this.trianglePoint.distanceToSquared(this.queryPoint);

        if (distanceSq < this.bestDistanceSq) {
          this.bestDistanceSq = distanceSq;
          this.bestPoint.copy(this.trianglePoint);
          this.found = true;
          triangle.getNormal(this.bestNormal);
          Triangle.getBarycoord(
            this.trianglePoint,
            triangle.a,
            triangle.b,
            triangle.c,
            this.bestBarycoord,
          );

          return distanceSq <= 1e-12;
        }

        return false;
      },
    };
  }

  /**
   * Signed distance from a world-space point to the reference surface.
   * Negative values mean the point is inside the reference surface.
   * Returns null when nothing is within the search radius.
   */
  signedDistance(worldPoint: Vector3): number | null {
    return this.query(worldPoint, null);
  }

  signedDistanceTo(worldPoint: Vector3, out: Vector3): number | null {
    return this.query(worldPoint, out);
  }

  private query(worldPoint: Vector3, out: Vector3 | null): number | null {
    if (!this.referenceBounds.containsPoint(worldPoint)) {
      return null;
    }

    this.queryPoint.copy(worldPoint).applyMatrix4(this.inverseReference);
    this.bestDistanceSq = this.maxDistanceSq;
    this.found = false;
    this.bvh.shapecast(this.callbacks);

    if (!this.found) {
      return null;
    }

    this.closestWorld.copy(this.bestPoint).applyMatrix4(this.referenceMatrix);
    const distance = this.closestWorld.distanceTo(worldPoint);

    this.bestNormal.applyMatrix3(this.referenceNormalMatrix).normalize();
    const dot =
      (worldPoint.x - this.closestWorld.x) * this.bestNormal.x +
      (worldPoint.y - this.closestWorld.y) * this.bestNormal.y +
      (worldPoint.z - this.closestWorld.z) * this.bestNormal.z;

    const interior =
      this.bestBarycoord.x > INTERIOR_EPSILON &&
      this.bestBarycoord.y > INTERIOR_EPSILON &&
      this.bestBarycoord.z > INTERIOR_EPSILON;
    const inside = interior && dot < 0 && distance > 1e-6;

    if (out) {
      out.copy(this.closestWorld);
    }

    return inside ? -distance : distance;
  }
}

/**
 * Reusable point-to-surface query. Used by the occlusion map and by the
 * auto-occlusion solver so both share one sign convention.
 */
export function createDistanceProbe(
  reference: AnalysisSurface,
  maxDistance: number,
): DistanceProbe {
  return new SurfaceProbe(reference, maxDistance);
}

function createStats(): SurfaceOcclusionStats {
  return {
    vertices: 0,
    collision: 0,
    contact: 0,
    near: 0,
    clearance: 0,
    none: 0,
    minDistance: Infinity,
    maxPenetration: 0,
  };
}

function analyzeSurface(
  subject: AnalysisSurface,
  reference: AnalysisSurface,
  maxDistance: number,
  paint: boolean = true,
): SurfaceOcclusionStats {
  const position = subject.geometry.getAttribute('position');
  if (!(position instanceof BufferAttribute)) {
    throw new Error('Analiz için BufferAttribute pozisyon verisi gerekli.');
  }

  const colors = ensureColorAttribute(subject.geometry);
  const colorArray = colors.array as Float32Array;
  const probe = new SurfaceProbe(reference, maxDistance);
  const stats = createStats();
  const worldPoint = new Vector3();
  const subjectMatrix = subject.matrixWorld;

  for (let i = 0; i < position.count; i += 1) {
    worldPoint.fromBufferAttribute(position, i).applyMatrix4(subjectMatrix);
    const signedDistance = probe.signedDistance(worldPoint);

    let band: OcclusionBand;
    if (signedDistance === null) {
      band = 'none';
    } else {
      band = classifyDistance(signedDistance);
      stats.minDistance = Math.min(stats.minDistance, signedDistance);
      if (signedDistance < 0) {
        stats.maxPenetration = Math.max(stats.maxPenetration, -signedDistance);
      }
    }

    stats.vertices += 1;
    stats[band] += 1;

    if (!paint) {
      continue;
    }

    const color = BAND_COLORS[band];
    const offset = i * 3;
    colorArray[offset] = color.r;
    colorArray[offset + 1] = color.g;
    colorArray[offset + 2] = color.b;
  }

  if (paint) {
    colors.needsUpdate = true;
  }

  return stats;
}

/** Which surfaces of a report should be painted with the live heatmap. */
export interface OcclusionPaintOptions {
  maxilla?: boolean;
  mandible?: boolean;
}

/**
 * Compute a signed, per-vertex occlusion map between the two arches and paint
 * the result into each geometry's `color` attribute.
 *
 * Both directions are evaluated, so each arch is coloured against the other.
 * The BVHs are built once per geometry and reused while the jaws move.
 *
 * `paint` lets the caller keep the statistics of a surface while another owner
 * (the cumulative motion trail) keeps its vertex colours.
 */
export function analyzeOcclusion(
  maxilla: AnalysisSurface,
  mandible: AnalysisSurface,
  maxDistance: number = MAX_SEARCH_DISTANCE_MM,
  paint: OcclusionPaintOptions = {},
): OcclusionReport {
  const startedAt = performance.now();

  const maxillaStats = analyzeSurface(maxilla, mandible, maxDistance, paint.maxilla ?? true);
  const mandibleStats = analyzeSurface(mandible, maxilla, maxDistance, paint.mandible ?? true);

  const finiteDistances = [maxillaStats.minDistance, mandibleStats.minDistance].filter(
    (value) => Number.isFinite(value),
  );
  const minSignedDistance =
    finiteDistances.length > 0 ? Math.min(...finiteDistances) : null;

  return {
    maxilla: maxillaStats,
    mandible: mandibleStats,
    minSignedDistance,
    durationMs: performance.now() - startedAt,
    vertexCount: maxillaStats.vertices + mandibleStats.vertices,
  };
}
