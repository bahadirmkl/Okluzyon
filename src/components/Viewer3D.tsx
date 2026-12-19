import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { Grid, OrbitControls } from '@react-three/drei';
import { useEffect, useMemo, useState } from 'react';
import {
  Box3,
  BufferGeometry,
  DoubleSide,
  Line,
  LineBasicMaterial,
  MathUtils,
  Matrix4,
  PerspectiveCamera,
  Vector3,
  type Material,
} from 'three';
import {
  analyzeOcclusion,
  createDistanceProbe,
  resetOcclusionColors,
  type OcclusionReport,
} from '../engine/occlusionAnalysis';
import { buildMandibleMatrix, getGeometryPivot } from '../engine/mandibleTransform';
import { paintEnvelope, type MotionTrail } from '../engine/motionTrail';
import { paintRemovalMap } from '../engine/occlusalAdjustment';
import type { PinReading } from '../engine/probePins';
import type { HeatmapMode } from '../hooks/useClinicalTools';
import type { SweepResult } from '../engine/pathSweep';
import type { ArticulatorGizmo } from '../hooks/useArticulator';
import type {
  AnalysisStatus,
  Jaw,
  JawAppearanceMap,
  LoadedModel,
  MandiblePose,
  ProbePin,
} from '../types';

/** Live probe reading under the cursor. */
export interface ProbeHover {
  jaw: Jaw;
  world: Vector3;
  closest: Vector3 | null;
  distance: number | null;
}

function describeProbe(distance: number | null): { label: string; tone: string } {
  if (distance === null) {
    return { label: 'Menzil dışı', tone: '#94a3b8' };
  }
  if (distance < 0) {
    return { label: 'Çakışma', tone: '#f87171' };
  }
  if (distance < 0.1) {
    return { label: 'Temas', tone: '#fb923c' };
  }
  if (distance < 0.25) {
    return { label: 'Yakın temas', tone: '#facc15' };
  }
  if (distance < 0.5) {
    return { label: 'Açıklık', tone: '#38bdf8' };
  }
  return { label: 'Temas yok', tone: '#94a3b8' };
}

interface Viewer3DProps {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  appearance: JawAppearanceMap;
  pose: MandiblePose;
  heatmapEnabled: boolean;
  /** True while the auto-occlusion solver drives the pose every frame. */
  analysisSuspended: boolean;
  fitToken: number;
  /** Cumulative motion envelope; it owns the mandible's vertex colours. */
  trail: MotionTrail | null;
  trailVersion: number;
  gizmo: ArticulatorGizmo | null;
  condylePoints: [Vector3, Vector3] | null;
  showCondyleGizmo: boolean;
  /** Deterministic full-path envelope; owns the mandible colours when set. */
  sweep: SweepResult | null;
  pins: ProbePin[];
  /** Live pin measurements; they follow the jaw and are re-measured. */
  pinReadings: PinReading[];
  /** Which heatmap owns the mandible colours. */
  colorMode: HeatmapMode;
  removalMap: Float32Array | null;
  meshVersion: number;
  onAddPin: (pin: Omit<ProbePin, 'id'>) => void;
  onReport: (report: OcclusionReport | null) => void;
  onAnalysisStatusChange: (status: AnalysisStatus) => void;
}

interface CameraControlsLike {
  target: Vector3;
  update: () => void;
}

const IDENTITY_MATRIX = new Matrix4();

interface CameraRigProps {
  sceneBox: Box3 | null;
  fitToken: number;
}

function CameraRig({ sceneBox, fitToken }: CameraRigProps) {
  const camera = useThree((state) => state.camera);
  const controls = useThree(
    (state) => state.controls,
  ) as unknown as CameraControlsLike | null;
  const size = useThree((state) => state.size);

  useEffect(() => {
    if (!sceneBox || sceneBox.isEmpty() || size.width === 0 || size.height === 0) {
      return;
    }

    const center = sceneBox.getCenter(new Vector3());
    const radius = Math.max(sceneBox.getSize(new Vector3()).length() / 2, 6);
    const perspectiveCamera = camera as PerspectiveCamera;
    const verticalFov = MathUtils.degToRad(perspectiveCamera.fov || 40);
    // A narrow viewport crops the arch if only the vertical FOV is honoured, so
    // the fit uses whichever field of view is tighter.
    const aspect = size.width / Math.max(size.height, 1);
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect);
    const limitingFov = Math.min(verticalFov, horizontalFov);
    const distance = (radius / Math.sin(limitingFov / 2)) * 1.18;
    const viewDirection = new Vector3(0.92, 0.52, 1).normalize();

    camera.position.copy(center).addScaledVector(viewDirection, distance);
    camera.near = Math.max(distance / 200, 0.01);
    camera.far = Math.max(distance * 20, 500);
    camera.updateProjectionMatrix();

    if (controls) {
      controls.target.copy(center);
      controls.update();
    }
  }, [camera, controls, fitToken, sceneBox, size.width, size.height]);

  return null;
}

interface JawMaterialProps {
  opacity: number;
  wireframe: boolean;
}

function JawMaterial({ opacity, wireframe }: JawMaterialProps) {
  const transparent = opacity < 0.999;

  return (
    <meshStandardMaterial
      color="#ffffff"
      vertexColors
      metalness={0.05}
      roughness={0.54}
      side={DoubleSide}
      transparent={transparent}
      opacity={opacity}
      depthWrite={!transparent}
      wireframe={wireframe}
    />
  );
}

interface CondyleGizmoProps {
  gizmo: ArticulatorGizmo;
  current: [Vector3, Vector3] | null;
}

/** Intercondylar hinge axis and the condylar paths of the active movement. */
function CondyleGizmo({ gizmo, current }: CondyleGizmoProps) {
  const lines = useMemo(() => {
    const makeLine = (points: Vector3[], color: string, opacity: number) =>
      new Line(
        new BufferGeometry().setFromPoints(points),
        new LineBasicMaterial({ color, transparent: true, opacity }),
      );

    return [
      makeLine(gizmo.hinge, '#2dd4bf', 0.6),
      makeLine(gizmo.rightPath, '#38bdf8', 0.5),
      makeLine(gizmo.leftPath, '#38bdf8', 0.5),
    ];
  }, [gizmo]);

  useEffect(
    () => () => {
      for (const line of lines) {
        line.geometry.dispose();
        (line.material as Material).dispose();
      }
    },
    [lines],
  );

  return (
    <group>
      {lines.map((line, index) => (
        <primitive key={index} object={line} />
      ))}
      {gizmo.hinge.map((point, index) => (
        <mesh key={`hinge-${index}`} position={point}>
          <sphereGeometry args={[0.55, 12, 10]} />
          <meshBasicMaterial color="#2dd4bf" transparent opacity={0.8} />
        </mesh>
      ))}
      {current?.map((point, index) => (
        <mesh key={`current-${index}`} position={point}>
          <sphereGeometry args={[0.4, 10, 8]} />
          <meshBasicMaterial color="#f8fafc" />
        </mesh>
      ))}
    </group>
  );
}

interface SceneContentsProps {
  maxilla: LoadedModel | null;
  mandible: LoadedModel | null;
  appearance: JawAppearanceMap;
  pose: MandiblePose;
  mandiblePivot: Vector3;
  fitToken: number;
  sceneBox: Box3 | null;
  showCondyleGizmo: boolean;
  gizmo: ArticulatorGizmo | null;
  condylePoints: [Vector3, Vector3] | null;
  pins: ProbePin[];
  pinReadings: PinReading[];
  hover: ProbeHover | null;
  onAddPin: (pin: Omit<ProbePin, 'id'>) => void;
  onHover: (hover: ProbeHover | null) => void;
}

/** Thin connector between the probed point and its closest point opposite. */
function HoverLine({ from, to }: { from: Vector3; to: Vector3 }) {
  const line = useMemo(
    () =>
      new Line(
        new BufferGeometry().setFromPoints([from, to]),
        new LineBasicMaterial({ color: '#2dd4bf', transparent: true, opacity: 0.95 }),
      ),
    [from, to],
  );

  useEffect(
    () => () => {
      line.geometry.dispose();
      (line.material as Material).dispose();
    },
    [line],
  );

  return <primitive object={line} />;
}

function SceneContents({
  maxilla,
  mandible,
  appearance,
  pose,
  mandiblePivot,
  fitToken,
  sceneBox,
  showCondyleGizmo,
  gizmo,
  condylePoints,
  pinReadings,
  hover,
  onAddPin,
  onHover,
}: SceneContentsProps) {
  const ground = useMemo(() => {
    if (!sceneBox || sceneBox.isEmpty()) {
      return { x: 0, y: -14, z: 0 };
    }
    const center = sceneBox.getCenter(new Vector3());
    return {
      x: center.x,
      y: sceneBox.min.y - 8,
      z: center.z,
    };
  }, [sceneBox]);

  const mandibleMatrix = useMemo(
    () => (mandible ? buildMandibleMatrix(mandible.geometry, pose) : null),
    [mandible, pose],
  );

  // One probe per arch: hovering a jaw measures it against the other one.
  const maxillaProbe = useMemo(
    () =>
      maxilla
        ? createDistanceProbe({ geometry: maxilla.geometry, matrixWorld: IDENTITY_MATRIX }, 2)
        : null,
    [maxilla],
  );

  const mandibleProbe = useMemo(
    () =>
      mandible && mandibleMatrix
        ? createDistanceProbe({ geometry: mandible.geometry, matrixWorld: mandibleMatrix }, 2)
        : null,
    [mandible, mandibleMatrix],
  );

  const measure = (event: ThreeEvent<PointerEvent | MouseEvent>, jaw: Jaw) => {
    const probe = jaw === 'mandible' ? maxillaProbe : mandibleProbe;
    if (!probe) {
      return null;
    }
    const closest = new Vector3();
    const distance = probe.signedDistanceTo(event.point, closest);
    return { distance, closest: distance === null ? null : closest };
  };

  const handleHover = (event: ThreeEvent<PointerEvent>, jaw: Jaw) => {
    event.stopPropagation();
    const reading = measure(event, jaw);
    if (!reading) {
      return;
    }
    onHover({
      jaw,
      world: event.point.clone(),
      closest: reading.closest,
      distance: reading.distance,
    });
  };

  const handlePin = (event: ThreeEvent<MouseEvent>, jaw: Jaw) => {
    event.stopPropagation();
    const reading = measure(event, jaw);
    const local = event.object.worldToLocal(event.point.clone());

    // Snap to the nearest vertex of the hit face, so the pin keeps following the
    // surface after a virtual grinding pass moves that vertex.
    const mesh = event.object as unknown as { geometry?: BufferGeometry };
    const attribute = mesh.geometry?.getAttribute('position');
    const indexAttribute = mesh.geometry?.getIndex();
    let vertexIndex: number | null = null;

    if (attribute && event.faceIndex !== undefined && event.faceIndex !== null) {
      const base = event.faceIndex * 3;
      const candidates = indexAttribute
        ? [
            indexAttribute.getX(base),
            indexAttribute.getX(base + 1),
            indexAttribute.getX(base + 2),
          ]
        : [base, base + 1, base + 2];

      let best = Infinity;
      for (const candidate of candidates) {
        const dx = attribute.getX(candidate) - local.x;
        const dy = attribute.getY(candidate) - local.y;
        const dz = attribute.getZ(candidate) - local.z;
        const distance = dx * dx + dy * dy + dz * dz;
        if (distance < best) {
          best = distance;
          vertexIndex = candidate;
        }
      }
    }

    onAddPin({
      jaw,
      local: [local.x, local.y, local.z],
      vertexIndex,
      distance: reading ? reading.distance : null,
    });
  };

  return (
    <>
      <ambientLight intensity={0.42} />
      <hemisphereLight args={['#dbeafe', '#08131c', 0.6]} />
      <directionalLight position={[42, 70, 48]} intensity={1.5} color="#f8fafc" />
      <directionalLight position={[-55, 24, -28]} intensity={0.5} color="#7dd3fc" />
      <directionalLight position={[8, 16, -60]} intensity={0.45} color="#2dd4bf" />

      {sceneBox ? (
        <Grid
          position={[ground.x, ground.y, ground.z]}
          args={[160, 160]}
          cellSize={2}
          cellThickness={0.55}
          cellColor="#162838"
          sectionSize={10}
          sectionThickness={0.9}
          sectionColor="#214458"
          fadeDistance={180}
          fadeStrength={1.4}
          infiniteGrid
          followCamera={false}
        />
      ) : null}

      {maxilla ? (
        <mesh
          geometry={maxilla.geometry}
          visible={appearance.maxilla.visible}
          castShadow={false}
          receiveShadow={false}
          onPointerMove={(event) => handleHover(event, 'maxilla')}
          onPointerOut={() => onHover(null)}
          onClick={(event) => handlePin(event, 'maxilla')}
        >
          <JawMaterial
            opacity={appearance.maxilla.opacity}
            wireframe={appearance.maxilla.wireframe}
          />
        </mesh>
      ) : null}

      {mandible ? (
        <group
          position={[
            mandiblePivot.x + pose.x,
            mandiblePivot.y + pose.y,
            mandiblePivot.z + pose.z,
          ]}
          rotation={[
            MathUtils.degToRad(pose.rotX),
            MathUtils.degToRad(pose.rotY),
            MathUtils.degToRad(pose.rotZ),
          ]}
        >
          <mesh
            geometry={mandible.geometry}
            position={[-mandiblePivot.x, -mandiblePivot.y, -mandiblePivot.z]}
            visible={appearance.mandible.visible}
            castShadow={false}
            receiveShadow={false}
            onPointerMove={(event) => handleHover(event, 'mandible')}
            onPointerOut={() => onHover(null)}
            onClick={(event) => handlePin(event, 'mandible')}
          >
            <JawMaterial
              opacity={appearance.mandible.opacity}
              wireframe={appearance.mandible.wireframe}
            />
          </mesh>
        </group>
      ) : null}

      {showCondyleGizmo && gizmo ? (
        <CondyleGizmo gizmo={gizmo} current={condylePoints} />
      ) : null}

      {pinReadings.length > 0 ? (
        <group>
          {pinReadings.map((reading) => {
            const world = new Vector3(reading.world[0], reading.world[1], reading.world[2]);
            const closest = reading.closest
              ? new Vector3(reading.closest[0], reading.closest[1], reading.closest[2])
              : null;
            const hit = reading.distance !== null && reading.distance < 0;
            return (
              <group key={reading.id}>
                <mesh position={world}>
                  <sphereGeometry args={[0.34, 12, 10]} />
                  <meshBasicMaterial color={hit ? '#f472b6' : '#fbbf24'} />
                </mesh>
                {closest ? (
                  <>
                    <mesh position={closest}>
                      <sphereGeometry args={[0.2, 10, 8]} />
                      <meshBasicMaterial color="#2dd4bf" />
                    </mesh>
                    <HoverLine from={world} to={closest} />
                  </>
                ) : null}
              </group>
            );
          })}
        </group>
      ) : null}

      {hover ? (
        <group>
          <mesh position={hover.world}>
            <sphereGeometry args={[0.3, 12, 10]} />
            <meshBasicMaterial color="#f8fafc" />
          </mesh>
          {hover.closest ? (
            <>
              <mesh position={hover.closest}>
                <sphereGeometry args={[0.22, 10, 8]} />
                <meshBasicMaterial color="#2dd4bf" />
              </mesh>
              <HoverLine from={hover.world} to={hover.closest} />
            </>
          ) : null}
        </group>
      ) : null}

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.075}
        rotateSpeed={0.82}
        zoomSpeed={0.9}
        panSpeed={0.75}
        minDistance={4}
        maxDistance={900}
      />

      <CameraRig sceneBox={sceneBox} fitToken={fitToken} />
    </>
  );
}

export function Viewer3D({
  maxilla,
  mandible,
  appearance,
  pose,
  heatmapEnabled,
  analysisSuspended,
  fitToken,
  trail,
  trailVersion,
  gizmo,
  condylePoints,
  showCondyleGizmo,
  sweep,
  pins,
  pinReadings,
  colorMode,
  removalMap,
  meshVersion,
  onAddPin,
  onReport,
  onAnalysisStatusChange,
}: Viewer3DProps) {
  const [hover, setHover] = useState<ProbeHover | null>(null);
  const mandiblePivot = useMemo(
    () => (mandible ? getGeometryPivot(mandible.geometry) : new Vector3()),
    [mandible],
  );

  const sceneBox = useMemo(() => {
    const combined = new Box3();
    let hasGeometry = false;

    if (maxilla?.geometry.boundingBox) {
      combined.union(maxilla.geometry.boundingBox);
      hasGeometry = true;
    }
    if (mandible?.geometry.boundingBox) {
      combined.union(mandible.geometry.boundingBox);
      hasGeometry = true;
    }

    // The condyles sit well behind the arch; include them while the helper is
    // visible so the camera fit does not leave them off screen.
    if (showCondyleGizmo && gizmo) {
      for (const point of [...gizmo.hinge, ...gizmo.rightPath, ...gizmo.leftPath]) {
        combined.expandByPoint(point);
      }
      hasGeometry = true;
    }

    return hasGeometry ? combined : null;
  }, [gizmo, mandible, maxilla, showCondyleGizmo]);

  useEffect(() => {
    // The solver updates the pose on every frame; keep the previous heatmap
    // instead of running a full analysis per iteration.
    if (analysisSuspended) {
      // The pose is being driven by the solver; clear the stale numbers so the
      // legend never reports a pose the jaws are no longer in.
      onReport(null);
      onAnalysisStatusChange('idle');
      return;
    }

    if (!maxilla || !mandible) {
      if (maxilla) {
        resetOcclusionColors(maxilla.geometry);
      }
      if (mandible) {
        resetOcclusionColors(mandible.geometry);
      }
      onReport(null);
      onAnalysisStatusChange('idle');
      return;
    }

    if (!heatmapEnabled) {
      resetOcclusionColors(maxilla.geometry);
      resetOcclusionColors(mandible.geometry);
      onReport(null);
      onAnalysisStatusChange('idle');
      return;
    }

    onAnalysisStatusChange('running');
    let cancelled = false;

    // Short debounce keeps articulation sliders responsive; the heatmap runs
    // as soon as the gesture pauses and never depends on R3F mount timing.
    const timer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }

      const report = analyzeOcclusion(
        {
          geometry: maxilla.geometry,
          matrixWorld: IDENTITY_MATRIX,
        },
        {
          geometry: mandible.geometry,
          matrixWorld: buildMandibleMatrix(mandible.geometry, pose),
        },
        undefined,
        // The trail, the swept envelope and the removal map all own the mandible.
        { mandible: !trail && !sweep && colorMode !== 'removal' },
      );

      if (!cancelled) {
        onReport(report);
        onAnalysisStatusChange('ready');
      }
    }, 75);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    analysisSuspended,
    heatmapEnabled,
    mandible,
    maxilla,
    meshVersion,
    onAnalysisStatusChange,
    onReport,
    pose,
    sweep,
    trail,
    colorMode,
    removalMap,
  ]);

  // Repaint the accumulated envelope after every capture. Runs after the
  // capture in the parent, so the painted envelope is never a frame behind.
  useEffect(() => {
    if (!trail || !mandible) {
      return;
    }
    trail.paint(mandible.geometry);
  }, [mandible, trail, trailVersion]);

  // The sweep records every vertex, so it paints the exact envelope.
  useEffect(() => {
    if (!sweep || !mandible || colorMode === 'removal') {
      return;
    }
    paintEnvelope(mandible.geometry, sweep.envelope);
  }, [colorMode, mandible, sweep]);

  // Removal map: where and how much material the virtual grinding took away.
  useEffect(() => {
    if (!removalMap || !mandible || colorMode !== 'removal') {
      return;
    }
    paintRemovalMap(mandible.geometry, removalMap);
  }, [colorMode, mandible, removalMap]);

  return (
    <div className="absolute inset-0 h-full w-full">
      <Canvas
        dpr={[1, 2]}
        style={{ width: '100%', height: '100%', display: 'block' }}
        camera={{ position: [0, 46, 82], fov: 40, near: 0.01, far: 2400 }}
        gl={{
          antialias: true,
          alpha: true,
          toneMappingExposure: 1,
          powerPreference: 'high-performance',
        }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x000000, 0);
        }}
      >
        <SceneContents
          maxilla={maxilla}
          mandible={mandible}
          appearance={appearance}
          pose={pose}
          mandiblePivot={mandiblePivot}
          fitToken={fitToken}
          sceneBox={sceneBox}
          showCondyleGizmo={showCondyleGizmo}
          gizmo={gizmo}
          condylePoints={condylePoints}
          pins={pins}
          pinReadings={pinReadings}
          hover={hover}
          onAddPin={onAddPin}
          onHover={setHover}
        />
      </Canvas>

      {hover ? (
        <div className="pointer-events-none absolute left-4 top-[68px] z-20 max-w-[240px] rounded-lg border border-white/10 bg-[#050c13]/85 px-2.5 py-2 backdrop-blur-md">
          <p className="font-mono text-[13px] leading-none text-slate-100">
            {hover.distance === null ? '—' : `${hover.distance.toFixed(3)} mm`}
          </p>
          <p
            className="mt-1 text-[9px] font-medium uppercase tracking-[0.12em]"
            style={{ color: describeProbe(hover.distance).tone }}
          >
            {describeProbe(hover.distance).label}
          </p>
          <p className="mt-0.5 text-[8px] text-slate-500">
            {hover.jaw === 'mandible' ? 'Mandibula → maksilla' : 'Maksilla → mandibula'}
          </p>
        </div>
      ) : null}
    </div>
  );
}
