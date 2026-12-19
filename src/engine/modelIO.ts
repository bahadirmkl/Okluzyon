import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { Matrix4, Vector3, type BufferGeometry } from 'three';
import { prepareGeometry } from './occlusionAnalysis';
import type { LoadedModel } from '../types';

export const ACCEPTED_MODEL_EXTENSIONS = ['.stl', '.ply'];

export function isSupportedModelFile(file: File): boolean {
  const lowerName = file.name.toLowerCase();
  return ACCEPTED_MODEL_EXTENSIONS.some((extension) => lowerName.endsWith(extension));
}

function parseGeometry(buffer: ArrayBuffer, extension: string): BufferGeometry {
  switch (extension) {
    case 'stl':
      return new STLLoader().parse(buffer);
    case 'ply':
      return new PLYLoader().parse(buffer);
    default:
      throw new Error('Desteklenmeyen dosya türü. Yalnızca .stl ve .ply yüklenebilir.');
  }
}

/**
 * Parse an STL or PLY file and normalise it for the occlusion pipeline.
 * Scans are expected to be in millimetres and pre-aligned in the scanner frame.
 */
export async function loadModelFile(file: File): Promise<LoadedModel> {
  if (file.size === 0) {
    throw new Error('Dosya boş. Geçerli bir STL/PLY modeli seçin.');
  }

  const name = file.name.toLowerCase();
  const extension = name.split('.').pop() ?? '';
  if (!ACCEPTED_MODEL_EXTENSIONS.includes(`.${extension}`)) {
    throw new Error('Desteklenmeyen dosya türü. Yalnızca .stl ve .ply yüklenebilir.');
  }

  let geometry: BufferGeometry;
  try {
    const buffer = await file.arrayBuffer();
    geometry = parseGeometry(buffer, extension);
  } catch {
    throw new Error('Model okunamadı. Dosyanın geçerli bir STL/PLY olduğundan emin olun.');
  }

  const position = geometry.getAttribute('position');
  if (!position || position.count < 3) {
    geometry.dispose();
    throw new Error('Model okunamadı: geometri boş veya geçersiz.');
  }

  prepareGeometry(geometry);

  const boundingBox = geometry.boundingBox;
  if (
    !boundingBox ||
    ![boundingBox.min.x, boundingBox.min.y, boundingBox.min.z, boundingBox.max.x, boundingBox.max.y, boundingBox.max.z].every(
      Number.isFinite,
    )
  ) {
    geometry.dispose();
    throw new Error('Model koordinatları geçersiz (NaN/Infinity). Dosyayı kontrol edin.');
  }

  const size = boundingBox.getSize(new Vector3());
  const index = geometry.getIndex();

  return {
    name: file.name,
    geometry,
    vertexCount: position.count,
    triangleCount: Math.round((index ? index.count : position.count) / 3),
    sizeMm: [size.x, size.y, size.z],
    source: 'file',
  };
}

/**
 * Binary STL of a geometry, optionally baked into a world transform.
 *
 *  80 bytes  header
 *   4 bytes  triangle count
 *  50 bytes  normal + 3 vertices + attribute per triangle
 */
export function geometryToBinarySTL(
  geometry: BufferGeometry,
  matrixWorld?: Matrix4,
): ArrayBuffer {
  const position = geometry.getAttribute('position');
  if (!position) {
    throw new Error('Dışa aktarma için pozisyon verisi gerekli.');
  }

  const index = geometry.getIndex();
  const triangleCount = Math.floor((index ? index.count : position.count) / 3);
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangleCount, true);

  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();
  const normal = new Vector3();
  let offset = 84;

  const read = (target: Vector3, vertex: number) => {
    target.fromBufferAttribute(position, vertex);
    if (matrixWorld) {
      target.applyMatrix4(matrixWorld);
    }
  };

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    read(a, index ? index.getX(triangle * 3) : triangle * 3);
    read(b, index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1);
    read(c, index ? index.getX(triangle * 3 + 2) : triangle * 3 + 2);

    ab.subVectors(b, a);
    ac.subVectors(c, a);
    normal.crossVectors(ab, ac);
    if (normal.lengthSq() > 0) {
      normal.normalize();
    }

    view.setFloat32(offset, normal.x, true);
    view.setFloat32(offset + 4, normal.y, true);
    view.setFloat32(offset + 8, normal.z, true);
    view.setFloat32(offset + 12, a.x, true);
    view.setFloat32(offset + 16, a.y, true);
    view.setFloat32(offset + 20, a.z, true);
    view.setFloat32(offset + 24, b.x, true);
    view.setFloat32(offset + 28, b.y, true);
    view.setFloat32(offset + 32, b.z, true);
    view.setFloat32(offset + 36, c.x, true);
    view.setFloat32(offset + 40, c.y, true);
    view.setFloat32(offset + 44, c.z, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return buffer;
}

/** Trigger a browser download for generated content. */
export function downloadBlob(filename: string, content: Blob | ArrayBuffer | string): void {
  const blob =
    content instanceof Blob
      ? content
      : typeof content === 'string'
        ? new Blob([content], { type: 'application/json' })
        : new Blob([content], { type: 'model/stl' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Give the browser a tick to start the download before revoking.
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadGeometrySTL(
  geometry: BufferGeometry,
  filename: string,
  matrixWorld?: Matrix4,
): void {
  downloadBlob(filename, geometryToBinarySTL(geometry, matrixWorld));
}
