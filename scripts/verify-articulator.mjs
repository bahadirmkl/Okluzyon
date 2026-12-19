/**
 * Headless verification for the phase-3 digital articulator.
 *
 *   node scripts/verify-articulator.mjs
 *
 * Covers the demo arch (interlocking MIP), the condyle kinematics (hinge axis,
 * condylar guidance, Bennett angle, chewing loop) and the cumulative motion
 * trail.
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

const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

try {
  const { createDemoModels } = await server.ssrLoadModule('/src/engine/demoModels.ts');
  const kin = await server.ssrLoadModule('/src/engine/articulatorKinematics.ts');
  const { buildMandibleMatrix, getGeometryPivot } = await server.ssrLoadModule(
    '/src/engine/mandibleTransform.ts',
  );
  const { analyzeOcclusion } = await server.ssrLoadModule('/src/engine/occlusionAnalysis.ts');
  const { MotionTrail } = await server.ssrLoadModule('/src/engine/motionTrail.ts');

  const demo = createDemoModels();
  const identity = new Matrix4();
  const maxillaSurface = { geometry: demo.maxilla.geometry, matrixWorld: identity };
  const pivot = getGeometryPivot(demo.mandible.geometry);
  const condyles = kin.deriveCondyleGeometry(demo.mandible.geometry.boundingBox);
  const params = kin.DEFAULT_ARTICULATOR_PARAMS;

  const analyse = (pose) => {
    const matrix = pose ? buildMandibleMatrix(demo.mandible.geometry, pose) : identity;
    return {
      matrix,
      report: analyzeOcclusion(
        maxillaSurface,
        { geometry: demo.mandible.geometry, matrixWorld: matrix },
        undefined,
        { maxilla: false, mandible: false },
      ),
    };
  };

  // ---------------------------------------------------------------- demo arch
  const mip = analyse(null).report;
  check(
    'MIP: iki ark birbirine değer, çakışma yok',
    mip.minSignedDistance > 0 && mip.maxilla.collision + mip.mandible.collision === 0,
    `min ${mip.minSignedDistance.toFixed(3)} mm · ${mip.mandible.contact} temas köşesi`,
  );

  check(
    'MIP: temas yayı tüm ark boyunca dağılır',
    mip.mandible.contact + mip.mandible.near > 400,
    `${mip.mandible.contact} temas + ${mip.mandible.near} yakın`,
  );

  const shifts = [0.25, 0.5, 1].map((dx) => ({
    dx,
    collisions: analyse({ ...{ x: dx, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0 } }).report.mandible
      .collision,
  }));
  check(
    'Yanal kilit: 0.25 mm kayma bile çakışma üretir',
    shifts[0].collisions > 50,
    `x=0.25 → ${shifts[0].collisions} çakışan`,
  );
  check(
    'Yanal kilit: kayma arttıkça çakışma artar',
    shifts[1].collisions > shifts[0].collisions && shifts[2].collisions > shifts[1].collisions,
    shifts.map((s) => `x=${s.dx}:${s.collisions}`).join(' · '),
  );

  // ------------------------------------------------------------- kinematics
  let roundTrip = 0;
  for (const { id } of kin.MOTION_MODES) {
    for (let i = 0; i <= 10; i += 1) {
      const t = i / 10;
      const world = kin.motionMatrix(kin.sampleMotion(id, t, params, condyles), params, condyles);
      const rebuilt = buildMandibleMatrix(demo.mandible.geometry, kin.poseAt(id, t, params, condyles, pivot));
      for (let k = 0; k < 16; k += 1) {
        roundTrip = Math.max(roundTrip, Math.abs(world.elements[k] - rebuilt.elements[k]));
      }
    }
  }
  check('Poz ↔ matris dönüşümü birebir', roundTrip < 1e-9, `max hata ${roundTrip.toExponential(1)}`);

  const incisalAt = (mode, t) => {
    const m = kin.motionMatrix(kin.sampleMotion(mode, t, params, condyles), params, condyles);
    return condyles.incisal.clone().applyMatrix4(m);
  };
  const condylesAt = (mode, t) => {
    const m = kin.motionMatrix(kin.sampleMotion(mode, t, params, condyles), params, condyles);
    return kin.condylePositions(m, condyles);
  };

  // opening
  const openDrops = [0.25, 0.5, 0.75, 1].map((t) => incisalAt('open', t).y - condyles.incisal.y);
  const monotonic = openDrops.every((value, index) => index === 0 || value < openDrops[index - 1]);
  check(
    'Açma: kesici noktası tek yönlü aşağı iner',
    monotonic && openDrops[3] < -8,
    `t=1 → ${openDrops[3].toFixed(1)} mm`,
  );

  const openCondyles = condylesAt('open', 0.35);
  const hingeTravel = Math.max(
    openCondyles.right.distanceTo(condyles.right),
    openCondyles.left.distanceTo(condyles.left),
  );
  check(
    'Açma: menteşe fazında kondiller yerinde kalır',
    hingeTravel < 1.5,
    `kondil kayması ${hingeTravel.toFixed(2)} mm`,
  );

  // protrusion
  const proRight = condylesAt('protrusion', 1).right.clone().sub(condyles.right);
  const proLeft = condylesAt('protrusion', 1).left.clone().sub(condyles.left);
  const proAngle = (Math.atan2(-proRight.y, -proRight.z) * 180) / Math.PI;
  check(
    'Protrüzyon: iki kondil simetrik, öne ve aşağı',
    near(proRight.x, 0, 1e-6) &&
      near(proLeft.x, 0, 1e-6) &&
      near(proRight.z, proLeft.z, 1e-6) &&
      proRight.z < -1 &&
      near(proAngle, params.condylarGuidance, 0.5),
    `Δz ${proRight.z.toFixed(2)} mm · eğim ${proAngle.toFixed(1)}°`,
  );

  const proIncisal = incisalAt('protrusion', 1).clone().sub(condyles.incisal);
  check(
    'Protrüzyon: kesici öne ve aşağı gider',
    proIncisal.z < -1 && proIncisal.y < -1,
    `Δy ${proIncisal.y.toFixed(2)} Δz ${proIncisal.z.toFixed(2)}`,
  );

  // lateral
  const rightLat = condylesAt('right-lateral', 1);
  const workingTravel = rightLat.right.distanceTo(condyles.right);
  const balancingTravel = rightLat.left.distanceTo(condyles.left);
  const balancing = rightLat.left.clone().sub(condyles.left);
  const bennett = (Math.atan2(balancing.x, -balancing.z) * 180) / Math.PI;
  check(
    'Sağ lateral: çalışan kondil pivot, dengeleyen kondil öne gider',
    workingTravel < balancingTravel * 0.5 && balancing.z < -1,
    `çalışan ${workingTravel.toFixed(2)} · dengeleyen ${balancingTravel.toFixed(2)} mm`,
  );
  check(
    'Sağ lateral: Bennett açısı medial kaymayı belirler',
    near(bennett, params.bennett, 6),
    `${bennett.toFixed(1)}° (hedef ${params.bennett}°)`,
  );

  const leftLat = condylesAt('left-lateral', 1);
  check(
    'Sol lateral: sağ lateralin aynası',
    near(leftLat.left.distanceTo(condyles.left), rightLat.right.distanceTo(condyles.right), 1e-6) &&
      near(leftLat.right.z - condyles.right.z, rightLat.left.z - condyles.left.z, 1e-6),
  );

  const chinRight = incisalAt('right-lateral', 1).x - condyles.incisal.x;
  const chinLeft = incisalAt('left-lateral', 1).x - condyles.incisal.x;
  check(
    'Lateral: çene çalışan tarafa hareket eder',
    chinRight > 1 && chinLeft < -1 && near(chinRight, -chinLeft, 0.05),
    `sağ ${chinRight.toFixed(2)} · sol ${chinLeft.toFixed(2)} mm`,
  );

  // chewing loop
  const loop = Array.from({ length: 48 }, (_, index) => incisalAt('chewing', index / 48));
  const start = loop[0];
  const end = incisalAt('chewing', 1);
  const area = loop.reduce((sum, point, index) => {
    const next = loop[(index + 1) % loop.length];
    return sum + (point.x * next.z - next.x * point.z) * 0.5;
  }, 0);
  const maxDrop = Math.min(...loop.map((point) => point.y - condyles.incisal.y));
  check('Çiğneme: döngü kapalı', start.distanceTo(end) < 0.05, `${start.distanceTo(end).toFixed(3)} mm`);
  check(
    'Çiğneme: gözyaşı damlası yörüngesi (kapalı, alanlı)',
    Math.abs(area) > 1 && maxDrop < -4,
    `alan ${Math.abs(area).toFixed(1)} mm² · max açılma ${maxDrop.toFixed(1)} mm`,
  );

  // ------------------------------------------------------------------- trail
  const trail = new MotionTrail(maxillaSurface, demo.mandible.geometry);
  const stations = 20;
  let previousMin = Infinity;
  let monotone = true;

  for (let i = 0; i <= stations; i += 1) {
    const pose = kin.poseAt('right-lateral', i / stations, params, condyles, pivot);
    trail.capture(demo.mandible.geometry, buildMandibleMatrix(demo.mandible.geometry, pose));
    const stats = trail.getStats();
    const value = stats.minDistance ?? Infinity;
    if (value > previousMin + 1e-9) {
      monotone = false;
    }
    previousMin = value;
  }

  const lateralStats = trail.getStats();
  check(
    'İz: kümülatif minimum boyunca tek yönlü azalır',
    monotone,
    `final ${lateralStats.minDistance?.toFixed(3)} mm`,
  );
  check(
    'İz: lateral hareket erken temas/çakışma biriktirir',
    lateralStats.collisions > 20 && lateralStats.contacts > 0,
    `${lateralStats.collisions} çakışan · ${lateralStats.contacts} temas · ${lateralStats.stations} istasyon`,
  );

  const trailMin = lateralStats.minDistance ?? 0;
  const openingTrail = new MotionTrail(maxillaSurface, demo.mandible.geometry);
  for (let i = 0; i <= stations; i += 1) {
    const pose = kin.poseAt('open', i / stations, params, condyles, pivot);
    openingTrail.capture(demo.mandible.geometry, buildMandibleMatrix(demo.mandible.geometry, pose));
  }
  const openingStats = openingTrail.getStats();
  check(
    'İz: saf açılmada çakışma birikmez',
    openingStats.collisions === 0,
    `${openingStats.collisions} çakışan · min ${openingStats.minDistance?.toFixed(3)} mm`,
  );
  check(
    'İz: lateral iz açılmadan daha kötü minimum verir',
    trailMin < (openingStats.minDistance ?? 0),
    `lateral ${trailMin.toFixed(3)} < açılma ${(openingStats.minDistance ?? 0).toFixed(3)}`,
  );

  // painting
  trail.paint(demo.mandible.geometry);
  const colors = demo.mandible.geometry.getAttribute('color');
  let red = 0;
  for (let i = 0; i < colors.count; i += 1) {
    if (colors.getX(i) > 0.8 && colors.getY(i) < 0.4 && colors.getZ(i) < 0.4) {
      red += 1;
    }
  }
  check('İz: kalıcı ısı haritası kırmızı çakışma bölgeleri boyar', red > 0, `${red} kırmızı köşe`);

  const before = trail.getEnvelope().slice();
  trail.reset();
  check(
    'İz: sıfırlama tüm kayıtları temizler',
    trail.getStats().stations === 0 &&
      trail.getStats().minDistance === null &&
      trail.getEnvelope().every((value) => value === Infinity) &&
      before.some((value) => Number.isFinite(value)),
  );

  // capture performance, the trail runs during playback
  const timingTrail = new MotionTrail(maxillaSurface, demo.mandible.geometry);
  const startedAt = performance.now();
  for (let i = 0; i <= 10; i += 1) {
    const pose = kin.poseAt('chewing', i / 10, params, condyles, pivot);
    timingTrail.capture(demo.mandible.geometry, buildMandibleMatrix(demo.mandible.geometry, pose));
  }
  const perStation = (performance.now() - startedAt) / 11;
  check(
    'İz: istasyon başına maliyet etkileşimli (< 25 ms)',
    perStation < 25,
    `${perStation.toFixed(1)} ms · ${timingTrail.sampled} örnek köşe`,
  );

  // gizmo data
  const paths = kin.condylarPaths('protrusion', params, condyles);
  const pathSpan = paths.right[0].distanceTo(paths.right[paths.right.length - 1]);
  check(
    'Gizmo: kondil yolu örnekleri üretilir',
    paths.right.length === paths.left.length && pathSpan > 3,
    `${paths.right.length} nokta · yol ${pathSpan.toFixed(1)} mm`,
  );
} finally {
  await server.close();
}

if (failures > 0) {
  console.error(`\n${failures} kontrol başarısız.`);
  process.exit(1);
}

console.log('\nTüm artikülatör kontrolleri geçti.');
