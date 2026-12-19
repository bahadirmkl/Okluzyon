/**
 * Headless verification for the phase-2 auto-occlusion solver.
 *
 *   node scripts/verify-auto-occlusion.mjs
 *
 * Starts from deliberately broken poses and asserts that the solver closes the
 * jaws (minimum distance ~ 0), keeps interpenetration near zero and raises the
 * number of contact vertices.
 */
import { createServer } from 'vite';
import { Matrix4 } from 'three';

const CASES = [
  {
    name: '1.5 mm open, 0.8 mm lateral, 3° tilt',
    start: { x: 0.8, y: -1.5, z: 0, rotX: 0, rotY: 0, rotZ: 3 },
  },
  {
    name: 'partial closure restart (0.37 mm open)',
    start: { x: 0.07, y: -0.37, z: -0.11, rotX: 0, rotY: 1.5, rotZ: 0 },
  },
  {
    name: '5 mm open, tilted and rotated',
    start: { x: 1.5, y: -5, z: 1, rotX: 3, rotY: -3, rotZ: 4 },
  },
];

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failures = 0;

try {
  const { createDemoModels } = await server.ssrLoadModule('/src/engine/demoModels.ts');
  const { AutoOcclusionSolver } = await server.ssrLoadModule(
    '/src/engine/autoOcclusionSolver.ts',
  );
  const { analyzeOcclusion } = await server.ssrLoadModule(
    '/src/engine/occlusionAnalysis.ts',
  );
  const { buildMandibleMatrix, roundPose } = await server.ssrLoadModule(
    '/src/engine/mandibleTransform.ts',
  );

  const demo = createDemoModels();
  const analyse = (pose) =>
    analyzeOcclusion(
      { geometry: demo.maxilla.geometry, matrixWorld: new Matrix4() },
      {
        geometry: demo.mandible.geometry,
        matrixWorld: buildMandibleMatrix(demo.mandible.geometry, pose),
      },
    );

  for (const testCase of CASES) {
    const started = performance.now();
    const solver = new AutoOcclusionSolver({
      maxilla: demo.maxilla,
      mandible: demo.mandible,
      startPose: testCase.start,
    });

    while (solver.step(50)) {
      /* run to convergence */
    }

    const pose = roundPose(solver.getPose());
    const before = analyse(testCase.start);
    const after = analyse(pose);

    const collisions = after.maxilla.collision + after.mandible.collision;
    const contactBefore = before.maxilla.contact + before.mandible.contact;
    const contactAfter = after.maxilla.contact + after.mandible.contact;
    const minDistance = after.minSignedDistance ?? 0;
    const vertexCount = after.vertexCount;

    const checks = {
      closes: Math.abs(minDistance) <= 0.05,
      // "Near zero": a handful of vertices may touch the opposing surface to
      // micro-metre depth while the search settles on the contact boundary.
      noPenetration: collisions <= Math.max(5, vertexCount * 0.002),
      moreContact: contactAfter > contactBefore,
    };
    const passed = Object.values(checks).every(Boolean);
    if (!passed) {
      failures += 1;
    }

    console.log(`${passed ? 'PASS' : 'FAIL'}  ${testCase.name}`);
    console.log(
      `      min ${minDistance.toFixed(3)} mm · collisions ${collisions} · ` +
        `contact ${contactBefore} → ${contactAfter} · ` +
        `loss ${solver.getMetrics().loss.toFixed(4)} · ` +
        `${solver.getIteration()} iterations · ${(performance.now() - started).toFixed(0)} ms`,
    );
    console.log(`      final pose ${JSON.stringify(pose)}`);
    for (const [name, ok] of Object.entries(checks)) {
      if (!ok) {
        console.log(`      failed check: ${name}`);
      }
    }
  }
} finally {
  await server.close();
}

if (failures > 0) {
  console.error(`\n${failures} case(s) failed.`);
  process.exit(1);
}

console.log('\nAll auto-occlusion cases passed.');
