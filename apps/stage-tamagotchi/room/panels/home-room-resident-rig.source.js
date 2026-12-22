import * as THREE from "../vendor/three.module.min.js";
import { buildAnimeHeadAndHair, buildMaidDressAndBody } from "./voxel-deepseek-sculpt.js";

const clamp = THREE.MathUtils.clamp;
const ease = (a, b, t) => THREE.MathUtils.smoothstep(t, a, b);
const pulse = (t, length, enter = .35, leave = .6) => ease(0, enter, t) * (1 - ease(length - leave, length, t));

const VALID_VARIANTS = new Set([
  "mv-knit",
  "live2d-classic",
  "live2d-chibi",
  "live2d-riceball",
  "live2d-cyber",
  "cozy-hoodie",
]);

function resolveVariant(appearance = {}) {
  if (appearance.variant && VALID_VARIANTS.has(appearance.variant)) return appearance.variant;
  if (appearance.accessory === "rice-bowl") return "live2d-riceball";
  if (appearance.accessory === "visor") return "live2d-cyber";
  if (appearance.accessory === "hoodie") return "cozy-hoodie";
  return "mv-knit";
}

let cachedMvPromise = null;
function loadMvVoxelsBuffer() {
  if (!cachedMvPromise) {
    const binUrl = new URL("../assets/deepseek-mv-voxels.bin", import.meta.url).href;
    cachedMvPromise = fetch(binUrl).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status} loading ${binUrl}`);
      return r.arrayBuffer();
    });
  }
  return cachedMvPromise;
}

function createMvKnitRig(root, appearance) {
  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const voxelMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .78, metalness: .02 });
  const meshes = [];
  let disposed = false;

  const joint = (parent, name, xyz) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(...xyz);
    parent.add(g);
    return g;
  };

  // Pivots matching the Y-normalized [0..1.48m] multi-view voxel space
  const hips = joint(root, "hips", [0, .25, 0]);
  const body = joint(hips, "body", [0, 0, 0]);
  const head = joint(body, "head", [0, .37, 0]);       // y=0.62 world
  const tailRoot = joint(hips, "tail", [0, -.01, -.10]); // y=0.24, z=-0.10 world
  const legL = joint(hips, "legL", [.09, -.01, 0]);    // x=+0.09, y=0.24 world
  const legR = joint(hips, "legR", [-.09, -.01, 0]);   // x=-0.09, y=0.24 world

  const partGroups = [
    { parent: body, offset: [0, .25, 0], receiveShadow: true },
    { parent: head, offset: [0, .62, 0], receiveShadow: false },
    { parent: tailRoot, offset: [0, .24, -.10], receiveShadow: true },
    { parent: legL, offset: [.09, .24, 0], receiveShadow: false },
    { parent: legR, offset: [-.09, .24, 0], receiveShadow: false },
  ];

  const ready = loadMvVoxelsBuffer().then((buf) => {
    if (disposed) return;
    const dv = new DataView(buf);
    const count = dv.getUint32(4, true);
    const vSize = dv.getFloat32(8, true);
    const buckets = [[], [], [], [], []];

    for (let i = 0; i < count; i++) {
      const off = 12 + i * 10;
      const gx = dv.getInt16(off, true);
      const gy = dv.getInt16(off + 2, true);
      const gz = dv.getInt16(off + 4, true);
      const r = dv.getUint8(off + 6);
      const g = dv.getUint8(off + 7);
      const b = dv.getUint8(off + 8);
      const part = clamp(dv.getUint8(off + 9), 0, 4);
      buckets[part].push([gx * vSize, gy * vSize, gz * vSize, r, g, b]);
    }

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    buckets.forEach((items, pIdx) => {
      if (!items.length) return;
      const spec = partGroups[pIdx];
      const inst = new THREE.InstancedMesh(sharedGeo, voxelMat, items.length);
      inst.name = `mv-part-${pIdx}`;
      inst.castShadow = true;
      inst.receiveShadow = spec.receiveShadow;
      inst.userData.station = "resident";

      const [ox, oy, oz] = spec.offset;
      for (let i = 0; i < items.length; i++) {
        const [wx, wy, wz, r, g, b] = items[i];
        dummy.position.set(wx - ox, wy - oy, wz - oz);
        dummy.scale.setScalar(vSize * 1.015);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
        col.setRGB(r / 255, g / 255, b / 255).convertSRGBToLinear();
        inst.setColorAt(i, col);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      spec.parent.add(inst);
      meshes.push(inst);
    });
  }).catch((err) => {
    console.warn("[mv-knit] Failed to load voxels:", err);
  });

  // Expose globally in window helper if preview script awaits it
  let age = 0, stride = 0, motion = 0, glanceAt = 1.4, lookYaw = 0, lookPitch = 0;
  let headYaw = 0, headPitch = 0, bodyYaw = 0, seed = 37, lastReduced = false;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

  function pose(dt, { distance = 0, speed = 0, sitting = 0, attention = 0, gazeYaw = 0, gazePitch = 0, turnRate = 0, reduced = false } = {}) {
    if (!reduced) age += dt;
    stride += distance / (appearance.height || 1) * Math.PI * 2;
    const damp = (a, b, rate) => reduced ? b : THREE.MathUtils.damp(a, b, rate, dt);
    motion = reduced ? 0 : damp(motion, clamp(speed / .85, 0, 1), 9);

    if (!reduced && age >= glanceAt) {
      lookYaw = (random() - .5) * .42;
      lookPitch = (random() - .5) * .10;
      glanceAt = age + 2.4 + random() * 3.5;
    }

    const greetTime = 3.2 - attention;
    const greeting = reduced || attention <= 0 ? 0 : pulse(greetTime, 3.2, .3, .75);
    const breathing = reduced ? 0 : Math.sin(age * 2.15) * .005;
    const weight = reduced ? 0 : Math.sin(age * .72) * .012 * (1 - motion) * (1 - sitting);
    const gaze = reduced ? 0 : greeting;

    bodyYaw = damp(bodyYaw, clamp(gazeYaw * .35, -.45, .45) * gaze + Math.sin(stride) * .04 * motion, 5);
    const headTarget = reduced ? 0 : THREE.MathUtils.lerp(lookYaw * (1 - motion * .6), clamp(gazeYaw - bodyYaw, -.42, .42), gaze);
    headYaw = damp(headYaw, headTarget, 5);
    headPitch = damp(headPitch, reduced ? .08 * sitting : (.10 + lookPitch) * sitting * (1 - greeting) + clamp(gazePitch, -.25, .25) * gaze + lookPitch * (1 - sitting) * (1 - gaze), 5);

    const bounce = reduced ? 0 : Math.abs(Math.sin(stride)) * .028 * motion * (1 - sitting) + Math.abs(Math.sin(greetTime * 8)) * .022 * greeting * (1 - sitting);
    // Align chibi skirt/legs to room chair seat height (0.76) smoothly when sitting
    hips.position.set(weight, THREE.MathUtils.lerp(.25, .74, sitting) + bounce, .06 * sitting);
    body.position.y = breathing;
    body.rotation.set(
      .055 * motion + .08 * sitting * (1 - greeting),
      bodyYaw,
      -weight * 1.1 + Math.sin(stride) * .025 * motion - clamp(turnRate, -2, 2) * .02 * motion
    );

    head.rotation.set(headPitch, headYaw, (reduced ? 0 : Math.sin(age * .75) * .022) + .08 * greeting);

    const step = Math.sin(stride) * .32 * motion * (1 - sitting);
    legL.rotation.x = THREE.MathUtils.lerp(step, -.95, sitting);
    legR.rotation.x = THREE.MathUtils.lerp(-step, -.95, sitting);

    // Gentle lively whale-tail wag + side curl when sitting in desk chair
    const wag = reduced ? 0 : Math.sin(age * 2.5 + stride * .4) * (.10 + .12 * motion + .22 * greeting);
    tailRoot.rotation.y = wag + sitting * .65;
    tailRoot.rotation.x = sitting * .14 + (reduced ? 0 : Math.cos(age * 2.0) * .035);

    const changed = !reduced || !lastReduced;
    lastReduced = reduced;
    return changed;
  }

  return {
    meshes,
    ready,
    pose,
    dispose() {
      disposed = true;
      root.clear();
      meshes.forEach((m) => m.dispose?.());
      sharedGeo.dispose();
      voxelMat.dispose();
    },
  };
}

// High-density micro-voxel sculpt of AIRI's DeepSeek-chan (大肥鱼小姐).
export function createResidentRig(root, appearance = {}) {
  const variant = resolveVariant(appearance);
  if (variant === "mv-knit") {
    return createMvKnitRig(root, appearance);
  }

  const isChibi = variant === "live2d-chibi" || variant === "live2d-riceball";
  const isRice = variant === "live2d-riceball";
  const isCyber = variant === "live2d-cyber";
  const isHoodie = variant === "cozy-hoodie";

  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const voxelMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .74, metalness: .04 });
  const meshes = [];
  const disposeCallbacks = [() => sharedGeo.dispose(), () => voxelMat.dispose()];

  function joint(parent, name, xyz) {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(...xyz);
    parent.add(g);
    return g;
  }

  const opts = { isChibi, isRice, isCyber, isHoodie, vSize: 0.0135 };
  const hips = joint(root, "hips", [0, .76, 0]);
  const body = joint(hips, "chest", [0, .12, 0]);
  if (isChibi) body.scale.set(1.02, .88, 1.02);

  const bodyRig = buildMaidDressAndBody(hips, body, opts, sharedGeo, voxelMat, meshes);

  const headMountY = (isChibi ? 24 : 26) * 0.0138 + .045;
  const head = joint(body, "head", [0, headMountY, 0]);
  const headCluster = joint(head, "head-cluster", [0, .205, 0]);
  headCluster.scale.setScalar(isChibi ? 1.18 : 1.0);

  const headRig = buildAnimeHeadAndHair(headCluster, opts, sharedGeo, voxelMat, meshes);

  if (appearance.accessory === "glasses") {
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b2232, roughness: .6 });
    disposeCallbacks.push(() => darkMat.dispose());
    const gz = .216;
    for (const side of [-1, 1]) {
      for (const y of [-.085, .025]) {
        const bar = new THREE.Mesh(sharedGeo, darkMat);
        bar.position.set(side * .094, y, gz); bar.scale.set(.14, .013, .016);
        headCluster.add(bar); meshes.push(bar);
      }
      for (const x of [.026, .162]) {
        const rim = new THREE.Mesh(sharedGeo, darkMat);
        rim.position.set(side * x, -.03, gz); rim.scale.set(.013, .118, .016);
        headCluster.add(rim); meshes.push(rim);
      }
      const arm = new THREE.Mesh(sharedGeo, darkMat);
      arm.position.set(side * .185, -.01, .11); arm.scale.set(.014, .014, .21);
      headCluster.add(arm); meshes.push(arm);
    }
    const bridge = new THREE.Mesh(sharedGeo, darkMat);
    bridge.position.set(0, -.01, gz); bridge.scale.set(.048, .013, .016);
    headCluster.add(bridge); meshes.push(bridge);
  }

  headRig.brows.forEach((b) => { b.userData.baseY = b.position.y; });
  headRig.pupils.forEach((p) => { p.userData.baseZ = p.position.z; });

  const { arms, elbows, hands, legs, knees, ankles, skirtPanels, tailRoot, tailSegments } = bodyRig;
  const { eyes, pupils, brows, locks, earFins } = headRig;

  let age = 0, stride = 0, motion = 0, blinkAt = 2.1, blinkStart = -10, glanceAt = 1.3;
  let lookYaw = 0, lookPitch = 0, headYaw = 0, headPitch = 0, bodyYaw = 0, gestureAt = 6.5;
  let gestureStart = -20, gestureKind = 0, seed = 37, lastReduced = false;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

  function footPose(index, z, y, hipY, sitting) {
    const a = .37, b = .33, down = hipY - y;
    const length = clamp(Math.hypot(down, z), .08, a + b - .001);
    const knee = Math.acos(clamp((length * length - a * a - b * b) / (2 * a * b), -1, 1));
    const hip = Math.atan2(-z, down) - Math.atan2(b * Math.sin(knee), a + b * Math.cos(knee));
    legs[index].rotation.x = THREE.MathUtils.lerp(hip, -Math.PI / 2, sitting);
    knees[index].rotation.x = THREE.MathUtils.lerp(knee, Math.PI / 2, sitting);
    ankles[index].rotation.x = -(legs[index].rotation.x + knees[index].rotation.x);
  }

  function pose(dt, { distance = 0, speed = 0, sitting = 0, attention = 0, gazeYaw = 0, gazePitch = 0, turnRate = 0, reduced = false } = {}) {
    if (!reduced) age += dt;
    stride += distance / (appearance.height || 1) * Math.PI * 2;
    const damp = (a, b, rate) => reduced ? b : THREE.MathUtils.damp(a, b, rate, dt);
    motion = reduced ? 0 : damp(motion, clamp(speed / .85, 0, 1), 9);
    if (!reduced && age >= blinkAt) { blinkStart = age; blinkAt = age + 2.6 + random() * 3.6; }
    if (!reduced && age >= glanceAt) {
      lookYaw = (random() - .5) * .85; lookPitch = (random() - .5) * .16;
      glanceAt = age + 2.4 + random() * 3.8;
    }
    if (!reduced && age >= gestureAt) {
      gestureStart = age; gestureKind = (gestureKind + 1) % 3; gestureAt = age + 7 + random() * 5;
    }
    const gestureTime = age - gestureStart;
    const gesture = reduced ? 0 : pulse(gestureTime, 3.6, .8, 1) * (1 - motion);
    const greetTime = 3.2 - attention;
    const greeting = reduced || attention <= 0 ? 0 : pulse(greetTime, 3.2, .3, .75);
    const wave = greeting * ease(.12, .48, greetTime);
    const breathing = reduced ? 0 : Math.sin(age * 2.15) * .005;
    const weight = reduced ? 0 : Math.sin(age * .68) * .016 * (1 - motion) * (1 - sitting);
    const reading = sitting * (1 - greeting);
    const ponder = reading * gesture * Number(gestureKind === 1);
    const adjust = reading * gesture * Number(gestureKind === 2);
    const stretch = (1 - sitting) * gesture * Number(gestureKind === 0) * (1 - greeting);
    const gaze = reduced ? 0 : greeting;

    bodyYaw = damp(bodyYaw, clamp(gazeYaw * .45, -.72, .72) * gaze + Math.sin(stride) * .045 * motion, 5);
    const headTarget = reduced ? 0 : THREE.MathUtils.lerp(lookYaw * (1 - motion * .65), clamp(gazeYaw - bodyYaw, -1.15, 1.15), gaze);
    headYaw = damp(headYaw, headTarget, 5);
    headPitch = damp(headPitch, reduced ? .12 * sitting : (.16 + lookPitch) * reading - ponder * .13 + gazePitch * gaze + lookPitch * (1 - sitting) * (1 - gaze), 5);

    hips.position.set(weight, .76 - .044 * motion * (1 - sitting) + Math.cos(stride * 2) * .01 * motion * (1 - sitting), .09 * sitting);
    body.position.y = .12 + breathing;
    body.rotation.set(.07 * motion + .13 * reading - .07 * stretch, bodyYaw, -weight * 1.2 + Math.sin(stride) * .025 * motion - clamp(turnRate, -2, 2) * .025 * motion);
    head.rotation.set(headPitch, headYaw, (reduced ? 0 : Math.sin(age * .71) * .022) + .085 * greeting - .07 * ponder);

    eyes.forEach((eye, index) => {
      const t = age - blinkStart - index * .012;
      const blink = reduced || t < 0 || t > .19 ? 0 : Math.sin(t / .19 * Math.PI);
      eye.scale.y = Math.max(.08, 1 - blink * .94 - greeting * .10);
      pupils[index].position.x = reduced ? 0 : clamp(headTarget - headYaw, -.6, .6) * .016 + headYaw * .008;
      pupils[index].position.y = reduced ? 0 : -headPitch * .016;
      brows[index].rotation.z = (index ? -1 : 1) * (.03 + greeting * .12 + ponder * .09);
      brows[index].position.y = brows[index].userData.baseY + greeting * .012;
    });

    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1, cycle = ((stride / (Math.PI * 2) + i * .5) % 1 + 1) % 1;
      const stance = cycle < .6, flight = (cycle - .6) / .4;
      const footZ = stance ? .26 - cycle / .6 * .52 : -.26 + ease(0, 1, flight) * .52;
      const footY = stance ? 0 : Math.sin(flight * Math.PI) * .13;
      footPose(i, footZ * motion + side * .015 * (1 - motion), .050 + footY * motion, hips.position.y, sitting);
      legs[i].rotation.z = weight * 1.2 * (1 - sitting);
      const swing = Math.sin(stride + i * Math.PI + .25) * motion;
      const restArm = -1.34 + ((appearance.height || 1) - 1) * .85;
      arms[i].rotation.set(swing * .45 * (1 - sitting) + restArm * reading - stretch * 1.1, -side * .07 * reading, side * (.12 + .06 * motion + .42 * stretch));
      elbows[i].rotation.set(-.14 - Math.max(0, -swing) * .32 - .52 * reading - stretch * .5, 0, 0);
      hands[i].rotation.set(-.08 * reading, 0, 0);
    }

    arms[0].rotation.x += ponder * .12; elbows[0].rotation.x -= ponder * .72;
    arms[1].rotation.y -= adjust * .30; hands[1].rotation.z += adjust * .12;
    arms[1].rotation.x = THREE.MathUtils.lerp(arms[1].rotation.x, -.35, wave);
    arms[1].rotation.z = THREE.MathUtils.lerp(arms[1].rotation.z, 1.02, wave);
    elbows[1].rotation.z = wave * (1.30 + Math.sin(greetTime * 13) * .18);
    elbows[1].rotation.x = THREE.MathUtils.lerp(elbows[1].rotation.x, -.3, wave);
    hands[1].rotation.z += wave * Math.sin(greetTime * 13 - .45) * .18;

    locks.forEach((lk, i) => {
      const ph = lk.userData.phase || i * .7;
      lk.rotation.z = lk.userData.lean + (reduced ? 0 : Math.sin(age * 2.15 - ph) * .015 + Math.sin(stride - .6) * motion * .04);
      lk.rotation.x = reduced ? 0 : -headPitch * .08 + Math.sin(stride - .8) * motion * .035;
    });

    skirtPanels.forEach((sp) => {
      sp.rotation.x = THREE.MathUtils.lerp(sp.userData.baseX, sp.userData.sitX, sitting) + Math.sin(stride * 2) * .015 * motion;
    });

    earFins.forEach((fin) => {
      const s = fin.userData.side || 1;
      const flutter = reduced ? 0 : Math.sin(age * 2.5 + s * .4) * (.04 + greeting * .08 + motion * .03);
      fin.rotation.z = fin.userData.baseZ + s * flutter;
      fin.rotation.y = reduced ? 0 : s * (.05 * Math.cos(age * 2.0) + greeting * .07);
    });

    const wagAmp = reduced ? 0 : (.10 + .14 * motion + .22 * greeting);
    const wagSpeed = 2.3 + 2.6 * motion + 3.4 * greeting;
    tailRoot.rotation.y = -.28 + sitting * .98;
    tailRoot.rotation.x = sitting * .16;
    tailSegments.forEach((seg, idx) => {
      const ph = age * wagSpeed - (seg.userData.phase || idx * .7);
      const isFluke = idx === tailSegments.length - 1;
      seg.rotation.y = (reduced ? 0 : Math.sin(ph) * wagAmp * (isFluke ? 1.35 : 1.0)) + (isFluke ? -.15 : -.08) + sitting * .16;
      seg.rotation.x = seg.userData.basePitch + (reduced ? 0 : Math.cos(ph * .7) * (.04 + .035 * motion));
    });

    const changed = !reduced || !lastReduced;
    lastReduced = reduced;
    return changed;
  }

  return {
    meshes,
    pose,
    dispose() {
      root.clear();
      meshes.forEach((m) => m.dispose?.());
      disposeCallbacks.forEach((fn) => fn());
    },
  };
}
