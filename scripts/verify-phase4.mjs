/**
 * Phase 4 verification: deterministic path sweep, tooth-guided deflection and
 * virtual occlusal adjustment.
 *
 *   node scripts/verify-phase4.mjs
 */
import { createServer } from 'vite';
import { Matrix4 } from 'three';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failures = 0;

function check(name, ok, detail = '') {
  if (!ok) {
    failures += 1;
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` · ${detail}` : ''}`);
}

const maxDiff = (a, b) => {
  let diff = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if (!Number.isFinite(a[i]) && !Number.isFinite(b[i])) {
      continue;
    }
    diff = Math.max(diff, Math.abs(a[i] - b[i]));
  }
  return diff;
};

try {
  const { createDemoModels } = await server.ssrLoadModule('/src/engine/demoModels.ts');
  const kin = await server.ssrLoadModule('/src/engine/articulatorKinematics.ts');
  const { sweepPath } = await server.ssrLoadModule('/src/engine/pathSweep.ts');
  const {
    grindPathPrematureContacts,
    grindPrematureContacts,
    restoreGeometry,
    snapshotGeometry,
  } = await server.ssrLoadModule('/src/engine/occlusalAdjustment.ts');
  const { geometryToBinarySTL } = await server.ssrLoadModule('/src/engine/modelIO.ts');
  const { buildClinicalReport } = await server.ssrLoadModule('/src/engine/clinicalReport.ts');

  const demo = createDemoModels();
  const mandible = demo.mandible.geometry;
  const maxillaSurface = { geometry: demo.maxilla.geometry, matrixWorld: new Matrix4() };
  const condyles = kin.deriveCondyleGeometry(mandible.boundingBox);
  const params = kin.DEFAULT_ARTICULATOR_PARAMS;
  const pivot = mandible.boundingBox.getCenter(new (await import('three')).Vector3());

  const sweep = (options) =>
    sweepPath({
      mode: 'right-lateral',
      params,
      condyles,
      pivot,
      mandible,
      maxilla: maxillaSurface,
      stations: 36,
      ...options,
    });

  // ------------------------------------------------------- deterministic sweep
  const rigidA = sweep({ deflect: false });
  const rigidB = sweep({ deflect: false });

  check(
    'Süpürme 36 istasyonu deterministik üretir',
    rigidA.stations.length === 36 &&
      rigidA.stations.every((station, index) => station.t === rigidB.stations[index].t),
    `${rigidA.stations.length} istasyon · ${Math.round(rigidA.durationMs)} ms`,
  );

  check(
    'Süpürme zarfı birebir tekrarlanabilir',
    maxDiff(rigidA.envelope, rigidB.envelope) === 0 &&
      rigidA.stations.every(
        (station, index) =>
          station.minDistance === rigidB.stations[index].minDistance &&
          station.reliefDeg === rigidB.stations[index].reliefDeg,
      ),
    `envelope Δ ${maxDiff(rigidA.envelope, rigidB.envelope)}`,
  );

  const position = mandible.getAttribute('position');
  let covered = 0;
  for (let i = 0; i < rigidA.envelope.length; i += 1) {
    if (Number.isFinite(rigidA.envelope[i])) {
      covered += 1;
    }
  }

  check(
    'Zarf tüm köşeleri izler, 2 mm menzile girenlerin tamamını kaydeder',
    rigidA.envelope.length === position.count && covered / position.count > 0.95,
    `${covered}/${position.count} köşe (%${((covered / position.count) * 100).toFixed(1)})`,
  );

  let unitError = 0;
  let directed = 0;
  for (let i = 0; i < rigidA.reliefDirection.length; i += 3) {
    if (!Number.isFinite(rigidA.envelope[i / 3])) {
      continue;
    }
    const length = Math.hypot(
      rigidA.reliefDirection[i],
      rigidA.reliefDirection[i + 1],
      rigidA.reliefDirection[i + 2],
    );
    directed += 1;
    unitError = Math.max(unitError, Math.abs(length - 1));
  }

  check(
    'Zarf her köşe için birim çıkış yönü saklar',
    directed === covered && unitError < 1e-4,
    `${directed} yön · maks |‖d‖−1| ${unitError.toExponential(1)}`,
  );

  check(
    'Sabit artikülatör yanal harekette çakışma üretir',
    (rigidA.minDistance ?? 0) < -0.3 && rigidA.collisions > 100,
    `min ${rigidA.minDistance?.toFixed(3)} mm · ${rigidA.collisions} çakışan`,
  );

  // -------------------------------------------------- tooth-guided deflection
  const guided = sweep({ deflect: true });

  check(
    'Diş rehberliği çakışmayı tam temasa çeker',
    (guided.minDistance ?? -1) >= -0.0005 && guided.collisions === 0,
    `min ${guided.minDistance?.toFixed(4)} mm · ${guided.collisions} çakışan`,
  );

  check(
    'Rehberlik yalnızca gerçekten çakışan istasyonlarda devreye girer',
    guided.reliefStations > 0 &&
      guided.reliefStations < guided.stations.length &&
      guided.stations.some((station) => station.reliefDeg === 0),
    `${guided.reliefStations}/${guided.stations.length} istasyon`,
  );

  check(
    'Kaçış miktarı fiziksel aralıkta raporlanır',
    guided.reliefMaxMm > 0.2 && guided.reliefMaxMm < 4 && guided.reliefMaxDeg < 6,
    `${guided.reliefMaxMm.toFixed(2)} mm · ${guided.reliefMaxDeg.toFixed(2)}°`,
  );

  const solved = guided.stations.filter((station) => station.reliefDeg > 0.001);
  check(
    'Rehberlik uygulanan her istasyon 0.00 mm sınırında',
    solved.every((station) => station.minDistance >= -0.001),
    `en kötü ${Math.min(...solved.map((station) => station.minDistance)).toFixed(4)} mm`,
  );

  check(
    'Rehberlik çakışmayı gerçekten azaltır (ham − çözülmüş)',
    guided.stations.every((station) => station.rawMinDistance <= station.minDistance + 1e-9),
  );

  // ------------------------------------------------------- virtual grinding
  const original = new Float32Array(position.array);
  const snapshot = snapshotGeometry(mandible);
  const single = grindPrematureContacts(mandible, maxillaSurface, {
    envelope: rigidA.envelope,
    directions: rigidA.reliefDirection,
    matrixWorld: new Matrix4(),
  });
  check(
    'Tek geçiş aşındırma köşe ve derinlik raporlar',
    single.affectedVertices > 0 && single.maxDepthMm > 0.2,
    `${single.affectedVertices} köşe · maks ${single.maxDepthMm.toFixed(3)} mm`,
  );
  restoreGeometry(mandible, snapshot);

  const grind = grindPathPrematureContacts(mandible, maxillaSurface, {
    sweep: { mode: 'right-lateral', params, condyles, pivot, stations: 36, deflect: false },
    maxIterations: 6,
    toleranceMm: 0.001,
  });

  check(
    'Aşındırma raporu köşe, derinlik ve hacim verir',
    grind.affectedVertices > 0 &&
      grind.maxDepthMm > 0.2 &&
      grind.meanDepthMm > 0 &&
      grind.removedVolumeMm3 > 0,
    `${grind.affectedVertices} köşe · maks ${grind.maxDepthMm.toFixed(3)} mm · ${grind.removedVolumeMm3.toFixed(2)} mm³`,
  );

  check(
    'Yinelemeli aşındırma sınırlı turda yakınsar',
    grind.iterations >= 1 && grind.iterations <= 7,
    `${grind.iterations} tur`,
  );

  const afterGrind = grind.sweep;
  check(
    'Aşındırma sonrası yörünge çakışması sıfırlanır',
    afterGrind.collisions === 0 && (afterGrind.minDistance ?? -1) >= -0.001,
    `min ${afterGrind.minDistance?.toFixed(4)} mm · ${afterGrind.collisions} çakışan`,
  );
  check(
    'Aşındırma sonrası temas yüzeyi korunur',
    afterGrind.contacts > 0,
    `${afterGrind.contacts} temas köşesi`,
  );

  // ------------------------------------------------------------ restore
  const restored = restoreGeometry(mandible, snapshot);
  const restoredPositions = mandible.getAttribute('position').array;
  check(
    'Geri alma orijinal geometriyi kayıpsız yükler',
    restored && maxDiff(restoredPositions, original) === 0,
    `Δ ${maxDiff(restoredPositions, original)} · ${original.length} float`,
  );

  const afterRestore = sweep({ deflect: false });
  check(
    'Geri alma sonrası zarf ilk taramayla birebir aynı',
    maxDiff(afterRestore.envelope, rigidA.envelope) === 0 &&
      afterRestore.stations.every(
        (station, index) => station.minDistance === rigidA.stations[index].minDistance,
      ),
  );

  // ------------------------------------------------------- exports
  const stl = geometryToBinarySTL(mandible, new Matrix4());
  const view = new DataView(stl);
  const triangles = view.getUint32(80, true);
  check(
    'Binary STL dışa aktarımı geçerli başlık ve boyut üretir',
    stl.byteLength === 84 + triangles * 50 && triangles === demo.mandible.triangleCount,
    `${triangles} üçgen · ${(stl.byteLength / 1024).toFixed(0)} kB`,
  );

  const normalLength = Math.hypot(
    view.getFloat32(84, true),
    view.getFloat32(88, true),
    view.getFloat32(92, true),
  );
  check(
    'STL normalleri birim uzunlukta',
    Math.abs(normalLength - 1) < 1e-3,
    `|n| ${normalLength.toFixed(5)}`,
  );

  const reportJson = buildClinicalReport({
    maxilla: demo.maxilla,
    mandible: demo.mandible,
    pose: { x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0 },
    occlusion: null,
    articulator: {
      mode: 'right-lateral',
      params,
      t: 0.5,
      telemetry: kin.motionTelemetry('right-lateral', 0.5, params, condyles),
    },
    sweep: guided,
    grind,
    pins: [{ id: 'p1', jaw: 'mandible', local: [1, 2, 3], distance: -0.142 }],
  });
  const parsed = JSON.parse(reportJson);
  check(
    'Klinik rapor JSON geçerli ve zarf özetini taşır',
    parsed.phase === 4 &&
      parsed.pathEnvelope?.stations === 36 &&
      parsed.pathEnvelope?.toothGuidedDeflection === true &&
      parsed.adjustment?.affectedVertices === grind.affectedVertices &&
      parsed.probes.length === 1,
    `${(reportJson.length / 1024).toFixed(0)} kB`,
  );
} finally {
  await server.close();
}

if (failures > 0) {
  console.error(`\n${failures} kontrol başarısız.`);
  process.exit(1);
}

console.log('\nTüm Faz 4 kontrolleri geçti.');
