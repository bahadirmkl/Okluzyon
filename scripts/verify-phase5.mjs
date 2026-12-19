/**
 * Phase 5 verification: frame-sliced jobs with progress/cancel, live pins,
 * Taubin relaxation and the removal heatmap.
 *
 *   node scripts/verify-phase5.mjs
 */
import { createServer } from 'vite';
import { Matrix4, Vector3 } from 'three';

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
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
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
  const { createSweepJob, sweepPath, sweepPathAsync } = await server.ssrLoadModule(
    '/src/engine/pathSweep.ts',
  );
  const {
    grindPathAsync,
    grindPrematureContacts,
    paintRemovalMap,
    restoreGeometry,
    snapshotGeometry,
  } = await server.ssrLoadModule('/src/engine/occlusalAdjustment.ts');
  const { measurePins, describePinDistance, findWorstContact } = await server.ssrLoadModule(
    '/src/engine/probePins.ts',
  );
  const { createDistanceProbe } = await server.ssrLoadModule('/src/engine/occlusionAnalysis.ts');
  const { buildMandibleMatrix } = await server.ssrLoadModule('/src/engine/mandibleTransform.ts');

  const demo = createDemoModels();
  const mandible = demo.mandible.geometry;
  const maxillaSurface = { geometry: demo.maxilla.geometry, matrixWorld: new Matrix4() };
  const condyles = kin.deriveCondyleGeometry(mandible.boundingBox);
  const params = kin.DEFAULT_ARTICULATOR_PARAMS;
  const pivot = mandible.boundingBox.getCenter(new Vector3());
  const position = mandible.getAttribute('position');

  const sweepOptions = {
    mode: 'right-lateral',
    params,
    condyles,
    pivot,
    mandible,
    maxilla: maxillaSurface,
    stations: 36,
    deflect: false,
  };

  // ------------------------------------------------ async sweep = sync sweep
  const sync = sweepPath(sweepOptions);

  const progressLog = [];
  const asyncResult = await sweepPathAsync(sweepOptions, {
    onProgress: (progress) => progressLog.push(progress),
  });

  check(
    'Asenkron süpürme senkronla birebir aynı zarfı üretir',
    asyncResult !== null &&
      maxDiff(asyncResult.envelope, sync.envelope) === 0 &&
      asyncResult.stations.length === sync.stations.length,
    `envelope Δ ${asyncResult ? maxDiff(asyncResult.envelope, sync.envelope) : 'n/a'}`,
  );

  const monotonic = progressLog.every(
    (entry, index) => index === 0 || entry.station >= progressLog[index - 1].station,
  );
  check(
    'İlerleme raporu tek yönlü ve 36 istasyonu kapsar',
    monotonic &&
      progressLog.length >= 36 &&
      progressLog[progressLog.length - 1].station === 36,
    `${progressLog.length} bildirim · son ${progressLog[progressLog.length - 1]?.station}/36`,
  );

  // ------------------------------------------------------------- cancel
  const job = createSweepJob(sweepOptions);
  let running = job.step();
  let stationsRun = 1;
  while (running && stationsRun < 5) {
    running = job.step();
    stationsRun += 1;
  }
  check(
    'Yarım kalan iş sonuç üretmez (iptal edilebilir)',
    job.result() === null && job.progress().station === 5 && job.total === 36,
    `${job.progress().station}/${job.total} istasyon`,
  );

  const cancelled = await sweepPathAsync(sweepOptions, { isCancelled: () => true });
  check('İptal edilen asenkron tarama null döner', cancelled === null);

  // ---------------------------------------------------------------- pins
  let pinIndex = -1;
  let worst = 0;
  for (let i = 0; i < sync.envelope.length; i += 1) {
    if (Number.isFinite(sync.envelope[i]) && sync.envelope[i] < worst) {
      worst = sync.envelope[i];
      pinIndex = i;
    }
  }

  const pin = {
    id: 'pin-1',
    jaw: 'mandible',
    local: [position.getX(pinIndex), position.getY(pinIndex), position.getZ(pinIndex)],
    vertexIndex: pinIndex,
    distance: null,
  };

  let worstStation = sync.stations[0];
  for (const station of sync.stations) {
    if (station.minDistance < worstStation.minDistance) {
      worstStation = station;
    }
  }

  const worstMatrix = kin.motionMatrix(
    kin.sampleMotion('right-lateral', worstStation.t, params, condyles),
    params,
    condyles,
  );

  const identityMatrix = new Matrix4();
  const before = measurePins([pin], maxillaSurface, {
    geometry: mandible,
    matrixWorld: identityMatrix,
  })[0];

  const expected = createDistanceProbe(maxillaSurface, 2).signedDistance(
    new Vector3(pin.local[0], pin.local[1], pin.local[2]),
  );

  check(
    'Pin mesafesi bağımsız probla aynı',
    before.distance !== null && expected !== null && Math.abs(before.distance - expected) < 1e-9,
    `${before.distance?.toFixed(4)} mm`,
  );

  const beforeWorst = measurePins([pin], maxillaSurface, {
    geometry: mandible,
    matrixWorld: worstMatrix,
  })[0];

  const openMatrix = kin.motionMatrix(kin.sampleMotion('open', 0.8, params, condyles), params, condyles);
  const moved = measurePins([pin], maxillaSurface, {
    geometry: mandible,
    matrixWorld: openMatrix,
  })[0];

  check(
    'Poz değişince pin mesafesi canlı güncellenir',
    moved.distance !== before.distance && moved.world[1] !== before.world[1],
    `${before.distance?.toFixed(3)} → ${moved.distance?.toFixed(3)} mm`,
  );

  check(
    'Pin durum etiketleri doğru sınıflanır',
    describePinDistance(-0.2) === 'çakışma' &&
      describePinDistance(0.05) === 'temas' &&
      describePinDistance(0.15) === 'yakın' &&
      describePinDistance(0.3) === 'açıklık' &&
      describePinDistance(null) === 'menzil dışı',
  );

  const worstFromEnvelope = findWorstContact({
    envelope: sync.envelope,
    geometry: mandible,
    maxilla: maxillaSurface,
    matrixWorld: new Matrix4(),
  });
  check(
    'En derin temas zarfından bulunur (oto-pin)',
    worstFromEnvelope !== null &&
      Math.abs(worstFromEnvelope.distance - (sync.minDistance ?? 0)) < 1e-9 &&
      worstFromEnvelope.vertexIndex >= 0,
    `köşe ${worstFromEnvelope?.vertexIndex} · ${worstFromEnvelope?.distance.toFixed(3)} mm`,
  );

  const worstFromPose = findWorstContact({
    geometry: mandible,
    maxilla: maxillaSurface,
    matrixWorld: new Matrix4(),
  });
  check(
    'Zarf yokken en kritik nokta poz ölçümüyle bulunur',
    worstFromPose !== null && Number.isFinite(worstFromPose.distance),
    `${worstFromPose?.distance.toFixed(3)} mm`,
  );

  // --------------------------------------------------------- async grind
  const original = new Float32Array(position.array);
  const snapshot = snapshotGeometry(mandible);
  const phases = [];

  const grind = await grindPathAsync(
    mandible,
    maxillaSurface,
    { sweep: sweepOptions, maxIterations: 4, toleranceMm: 0.001 },
    { onProgress: (progress) => phases.push(progress) },
  );

  check(
    'Asenkron aşındırma istasyon ve tur ilerlemesi bildirir',
    grind !== null &&
      phases.length > 40 &&
      phases.some((entry) => entry.phase === 'grind') &&
      phases.every((entry) => entry.maxIterations === 4),
    `${phases.length} bildirim · ${phases.filter((entry) => entry.phase === 'grind').length} tur`,
  );

  check(
    'Asenkron aşındırma çakışmayı sıfırlar',
    grind !== null &&
      grind.sweep.collisions === 0 &&
      (grind.sweep.minDistance ?? -1) >= -0.001,
    `min ${grind?.sweep.minDistance?.toFixed(4)} mm · ${grind?.iterations} tur`,
  );

  const afterWorst = measurePins([pin], maxillaSurface, {
    geometry: mandible,
    matrixWorld: worstMatrix,
  })[0];

  check(
    'Aşındırma sonrası pin çakışan istasyonda iyileşir (canlı takip)',
    afterWorst.distance !== null &&
      beforeWorst.distance !== null &&
      afterWorst.distance > beforeWorst.distance + 0.005,
    `${beforeWorst.distance?.toFixed(3)} → ${afterWorst.distance?.toFixed(3)} mm`,
  );

  let removalMax = 0;
  let removalCount = 0;
  for (let i = 0; i < grind.removal.length; i += 1) {
    if (grind.removal[i] > 0) {
      removalCount += 1;
      removalMax = Math.max(removalMax, grind.removal[i]);
    }
  }

  check(
    'Aşındırma haritası yalnızca işlenen köşeleri işaretler',
    removalCount > 0 &&
      removalCount <= grind.affectedVertices &&
      removalMax >= grind.maxDepthMm * 0.99 &&
      grind.removal.length === position.count,
    `${removalCount} köşe · maks ${removalMax.toFixed(3)} mm`,
  );

  paintRemovalMap(mandible, grind.removal);
  const colors = mandible.getAttribute('color');
  const baseIndex = Math.max(
    grind.removal.findIndex((value) => value === 0),
    0,
  );
  const baseColor = {
    r: colors.getX(baseIndex),
    g: colors.getY(baseIndex),
    b: colors.getZ(baseIndex),
  };
  let tinted = 0;
  for (let i = 0; i < colors.count; i += 1) {
    if (
      Math.abs(colors.getX(i) - baseColor.r) > 0.01 ||
      Math.abs(colors.getY(i) - baseColor.g) > 0.01 ||
      Math.abs(colors.getZ(i) - baseColor.b) > 0.01
    ) {
      tinted += 1;
    }
  }
  check(
    'Aşındırma haritası köşeleri renklendirir, dokunulmayanlar nötr kalır',
    tinted > 0 && tinted < colors.count,
    `${tinted} renkli / ${colors.count}`,
  );

  // ------------------------------------------------------------- restore
  const restored = restoreGeometry(mandible, snapshot);
  check(
    'Geri alma orijinal geometriyi kayıpsız yükler',
    restored && maxDiff(position.array, original) === 0,
    `Δ ${maxDiff(position.array, original)}`,
  );

  // ---------------------------------------------------- Taubin relaxation
  const adjacency = (() => {
    const index = mandible.getIndex();
    const count = position.count;
    const list = Array.from({ length: count }, () => []);
    const triangles = Math.floor((index ? index.count : count) / 3);
    for (let t = 0; t < triangles; t += 1) {
      const a = index ? index.getX(t * 3) : t * 3;
      const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      list[a].push(b, c);
      list[b].push(a, c);
      list[c].push(a, b);
    }
    return list;
  })();

  const roughness = (removal) => {
    const region = new Uint8Array(position.count);
    for (let i = 0; i < removal.length; i += 1) {
      if (removal[i] > 0) {
        region[i] = 1;
        for (let k = 0; k < adjacency[i].length; k += 1) {
          region[adjacency[i][k]] = 1;
        }
      }
    }

    let sum = 0;
    let count = 0;
    for (let i = 0; i < position.count; i += 1) {
      if (!region[i] || adjacency[i].length === 0) {
        continue;
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < adjacency[i].length; k += 1) {
        const n = adjacency[i][k];
        sx += position.getX(n);
        sy += position.getY(n);
        sz += position.getZ(n);
      }
      const inverse = 1 / adjacency[i].length;
      sum += Math.hypot(
        position.getX(i) - sx * inverse,
        position.getY(i) - sy * inverse,
        position.getZ(i) - sz * inverse,
      );
      count += 1;
    }

    return count > 0 ? sum / count : 0;
  };

  const grindOptions = {
    envelope: sync.envelope,
    directions: sync.reliefDirection,
    matrixWorld: new Matrix4(),
  };

  const plain = grindPrematureContacts(mandible, maxillaSurface, { ...grindOptions, relaxPasses: 0 });
  const plainRoughness = roughness(plain.removal);
  const plainResidual = plain.residual.minDistance ?? 0;

  restoreGeometry(mandible, snapshot);
  const relaxed = grindPrematureContacts(mandible, maxillaSurface, { ...grindOptions, relaxPasses: 2 });
  const relaxedRoughness = roughness(relaxed.removal);
  const relaxedResidual = relaxed.residual.minDistance ?? 0;

  check(
    'Taubin yumuşatma basamağı azaltır',
    relaxedRoughness < plainRoughness,
    `${plainRoughness.toFixed(4)} → ${relaxedRoughness.toFixed(4)} mm`,
  );

  check(
    'Yumuşatma çakışmayı geri getirmez',
    relaxedResidual >= plainResidual - 1e-4 && (relaxed.residual.collisions ?? 0) === 0,
    `min ${relaxedResidual.toFixed(4)} mm (düz ${plainResidual.toFixed(4)})`,
  );
} finally {
  await server.close();
}

if (failures > 0) {
  console.error(`\n${failures} kontrol başarısız.`);
  process.exit(1);
}

console.log('\nTüm Faz 5 kontrolleri geçti.');
