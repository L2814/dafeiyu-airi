import * as THREE from "../vendor/three.module.min.js";

// High-density voxel sculptor for AIRI's DeepSeek-chan (大肥鱼小姐) character.
// Uses sparse hash map -> neighbor-culled InstancedMesh with baked voxel AO.

export const PALETTE = {
  skin: 0xfff2ec,
  skinShade: 0xfadbd0,
  blush: 0xffa3b4,
  blushDeep: 0xff8098,
  mouth: 0x99525e,

  hairDeep: 0x152c66,
  hairDark: 0x1d3f91,
  hairMain: 0x2956c2,
  hairMid: 0x3b78e8,
  hairSpec: 0x76bfff,
  hairTip: 0x52e0ff,
  clipDark: 0x1b294d,
  clipBlue: 0x66b8ff,

  laceWhite: 0xfcfdff,
  laceShade: 0xd9e6f7,
  gold: 0xdcb456,
  goldBright: 0xf8dc80,

  navyDark: 0x121e42,
  navyMain: 0x1b3066,
  navyMid: 0x264691,

  bowSky: 0x2d8eff,
  bowSkyHi: 0x6ac4ff,
  gemGlow: 0x45e8ff,
  gemDeep: 0x1464f0,

  finTop: 0x193066,
  finMid: 0x2f6cd8,
  finBelly: 0xeef7ff,
  finShadow: 0xcbe0f7,

  tailTop: 0x1b3778,
  tailMid: 0x2e70e6,
  tailCyan: 0x4ec4ff,
  tailBelly: 0xf0f8ff,

  eyeLash: 0x19182b,
  eyeLashWarm: 0x4a2f3c,
  eyeWhite: 0xfafcff,
  eyeWhiteShade: 0xd6e2f2,
  irisTop: 0x0b2559,
  irisMid: 0x1968ec,
  irisGlow: 0x5aeaff,
  irisAqua: 0xaefdff,
  pupilDark: 0x08132e,
  sparkle: 0xffffff,

  steel: 0xd8e2ed,
  steelDark: 0x72859c,
  rice: 0xffffff,
  yolk: 0xfbbf24,
  visor: 0x4ae8ff,
};

function packKey(ix, iy, iz) {
  // Coordinates within [-512, 511] map bijectively into a safe integer key
  return ((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512);
}

export class VoxelCanvas {
  constructor(voxelSize = 0.014) {
    this.v = voxelSize;
    this.map = new Map();
  }

  set(ix, iy, iz, hex) {
    this.map.set(packKey(ix | 0, iy | 0, iz | 0), [ix | 0, iy | 0, iz | 0, hex]);
  }

  del(ix, iy, iz) {
    this.map.delete(packKey(ix | 0, iy | 0, iz | 0));
  }

  has(ix, iy, iz) {
    return this.map.has(packKey(ix | 0, iy | 0, iz | 0));
  }

  get(ix, iy, iz) {
    return this.map.get(packKey(ix | 0, iy | 0, iz | 0));
  }

  fillBox(x0, y0, z0, x1, y1, z1, hexFn) {
    const a0 = Math.round(x0), b0 = Math.round(y0), c0 = Math.round(z0);
    const a1 = Math.round(x1), b1 = Math.round(y1), c1 = Math.round(z1);
    for (let x = a0; x <= a1; x++) {
      for (let y = b0; y <= b1; y++) {
        for (let z = c0; z <= c1; z++) {
          const c = typeof hexFn === "function" ? hexFn(x, y, z) : hexFn;
          if (c != null) this.set(x, y, z, c);
        }
      }
    }
  }

  fillEllipsoid(cx, cy, cz, rx, ry, rz, colorFn) {
    const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
    const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
    const z0 = Math.floor(cz - rz), z1 = Math.ceil(cz + rz);
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      for (let y = y0; y <= y1; y++) {
        const dy = (y - cy) / ry;
        if (dx * dx + dy * dy > 1.05) continue;
        for (let z = z0; z <= z1; z++) {
          const dz = (z - cz) / rz;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 <= 1.0) {
            const c = typeof colorFn === "function" ? colorFn(x, y, z, dx, dy, dz, r2) : colorFn;
            if (c != null) this.set(x, y, z, c);
          }
        }
      }
    }
  }

  fillSphere(cx, cy, cz, r, colorFn) {
    this.fillEllipsoid(cx, cy, cz, r, r, r, colorFn);
  }

  // Sweeps continuous rounded blobs along a parametric curve P(t) -> {x,y,z,rx,ry,rz}
  fillTube(samples, evalFn, colorFn) {
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const st = evalFn(t);
      const rx = st.rx ?? st.r ?? 1.5;
      const ry = st.ry ?? st.r ?? rx;
      const rz = st.rz ?? st.r ?? rx;
      this.fillEllipsoid(st.x, st.y, st.z, rx, ry, rz, (vx, vy, vz, dx, dy, dz) =>
        typeof colorFn === "function" ? colorFn(t, vx, vy, vz, dx, dy, dz, st) : colorFn
      );
    }
  }

  // Extract neighbor-culled visible surface voxels with baked 26-neighbor soft AO
  toInstancedMesh(parent, sharedGeo, sharedMat, name = "voxel-part", { aoStrength = 0.012, enableShadows = true, receiveShadows = true } = {}) {
    const visible = [];
    for (const entry of this.map.values()) {
      const [x, y, z, hex] = entry;
      if (
        this.has(x + 1, y, z) && this.has(x - 1, y, z) &&
        this.has(x, y + 1, z) && this.has(x, y - 1, z) &&
        this.has(x, y, z + 1) && this.has(x, y, z - 1)
      ) {
        continue;
      }
      // Count 3x3x3 ambient occlusion neighbors in upper/adjacent crevices
      let occ = 0;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = 0; oy <= 1; oy++) {
          for (let oz = -1; oz <= 1; oz++) {
            if (ox === 0 && oy === 0 && oz === 0) continue;
            if (this.has(x + ox, y + oy, z + oz)) occ++;
          }
        }
      }
      visible.push([x, y, z, hex, occ]);
    }

    if (visible.length === 0) return null;

    const inst = new THREE.InstancedMesh(sharedGeo, sharedMat, visible.length);
    inst.name = name;
    inst.castShadow = enableShadows;
    inst.receiveShadow = receiveShadows;
    inst.userData.station = "resident";

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const v = this.v;

    for (let i = 0; i < visible.length; i++) {
      const [x, y, z, hex, occ] = visible[i];
      dummy.position.set(x * v, y * v, z * v);
      dummy.scale.set(v * 1.02, v * 1.02, v * 1.02);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);

      color.setHex(hex);
      const ao = Math.max(0.84, 1.0 - occ * aoStrength);
      color.multiplyScalar(ao);
      inst.setColorAt(i, color);
    }

    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    parent.add(inst);
    return inst;
  }
}

export function buildAnimeHeadAndHair(headCluster, opts, sharedGeo, sharedMat, meshes) {
  const { isChibi, isRice, isCyber, isHoodie, vSize = 0.0135 } = opts;
  const g = new VoxelCanvas(vSize);

  // 1. Soft Chibi Anime Head SDF (smooth continuous cheeks & chin, ZERO shadow shelves!)
  const rxHead = 16.5;
  const ryHead = 14.5;
  const rzHead = 14.2;
  const faceGrid = new VoxelCanvas(vSize);
  for (let x = -18; x <= 18; x++) {
    for (let y = -15; y <= 16; y++) {
      for (let z = -15; z <= 15; z++) {
        const cheekBoost = y < 1 && y > -10 ? Math.sin(((1 - y) / 11) * Math.PI) * 1.25 : 0;
        const chinPinch = y < -7 ? (-7 - y) * 0.42 : 0;
        const dx = x / Math.max(4, rxHead + cheekBoost - chinPinch);
        const dy = y / ryHead;
        const dz = z / (rzHead - (y < -8 ? (-8 - y) * 0.36 : 0));
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 <= 1.0) {
          let col = PALETTE.skin;
          if (y < -13 && z < 6) col = PALETTE.skinShade;
          if (z >= 9 && y <= -2 && y >= -7) {
            const cdist = Math.hypot((Math.abs(x) - 9.4) / 3.4, (y + 4.4) / 2.2);
            if (cdist < 0.62) col = PALETTE.blushDeep;
            else if (cdist < 1.05) col = PALETTE.blush;
          }
          faceGrid.set(x, y, z, col);
        }
      }
    }
  }
  const faceMesh = faceGrid.toInstancedMesh(headCluster, sharedGeo, sharedMat, "anime-face", { aoStrength: 0.002, enableShadows: true, receiveShadows: false });
  if (faceMesh) meshes.push(faceMesh);

  // Cute tiny anime nose dot & dainty fine-scale cat 'ω' smile mounted cleanly on face front!
  const detailVe = 0.0072;
  const mouthC = new VoxelCanvas(detailVe);
  mouthC.set(0, 7, 1, PALETTE.skinShade); // subtle delicate nose dot
  // Dainty small pink-brown ω smile (only ~4.5cm wide!)
  mouthC.set(-3, 1, 1, PALETTE.mouth);
  mouthC.set(-2, 0, 1, PALETTE.mouth);
  mouthC.set(-1, 0, 1, PALETTE.mouth);
  mouthC.set(0, 1, 1, PALETTE.mouth);
  mouthC.set(1, 0, 1, PALETTE.mouth);
  mouthC.set(2, 0, 1, PALETTE.mouth);
  mouthC.set(3, 1, 1, PALETTE.mouth);
  const mouthGroup = new THREE.Group();
  mouthGroup.position.set(0, -8.2 * vSize, 12.8 * vSize);
  headCluster.add(mouthGroup);
  const mouthMesh = mouthC.toInstancedMesh(mouthGroup, sharedGeo, sharedMat, "anime-mouth", { aoStrength: 0, enableShadows: false, receiveShadows: false });
  if (mouthMesh) meshes.push(mouthMesh);

  // Cute ears
  for (const side of [-1, 1]) {
    g.fillEllipsoid(side * 16.5, -2, 0, 2.2, 3.2, 2.5, (x) =>
      Math.abs(x) > 17 ? PALETTE.skin : PALETTE.skinShade
    );
  }

  // 2. Crown Dome Hair Helmet & Layered Curved Bangs (matching live2d_file.png!)
  for (let x = -20; x <= 20; x++) {
    for (let y = -12; y <= 20; y++) {
      for (let z = -20; z <= 17; z++) {
        const dx = x / 19.0;
        const dy = (y - 2.2) / 16.2;
        const dz = (z + 1.8) / 17.8;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 <= 1.0 && !faceGrid.has(x, y, z)) {
          const inFaceWindow = z > 3 && y < 12 && Math.abs(x) < (y > 2 ? 15.5 : 16.5);
          if (!inFaceWindow) {
            let col = PALETTE.hairMain;
            if (y >= 8 && y <= 12 && z > 6) col = PALETTE.hairMid;
            if (y < -4 || z < -15) col = PALETTE.hairDark;
            if (y < -9) col = PALETTE.hairDeep;
            if (y < -7 && z > -14 && Math.abs(x) > 12) col = PALETTE.hairTip;
            g.set(x, y, z, col);
          }
        }
      }
    }
  }

  // Sculpted Curved Front Bangs (7 overlapping volumetric hair strands hugging forehead!)
  const bangCurves = [
    { x0: -2, z0: 15.0, x1: -1, y1: -1.5, z1: 14.5, r0: 2.3, r1: 0.7 }, // central delicate wisp between eyes
    { x0: -6.5, z0: 14.5, x1: -8.5, y1: 1.5, z1: 14.5, r0: 3.1, r1: 0.9 },
    { x0: 6.0, z0: 14.5, x1: 8.0, y1: 1.5, z1: 14.5, r0: 3.1, r1: 0.9 },
    { x0: -11.5, z0: 12.5, x1: -14.2, y1: -1.5, z1: 13.0, r0: 3.0, r1: 1.1 },
    { x0: 11.5, z0: 12.5, x1: 14.2, y1: -1.5, z1: 13.0, r0: 3.0, r1: 1.1 },
    // Outer cheek-framing longer swept tendrils curving down past chin with cyan tips!
    { x0: -16.5, z0: 7.5, x1: -14.5, y1: -14.5, z1: 11.0, r0: 2.8, r1: 1.0, cyanTip: true },
    { x0: 16.5, z0: 7.5, x1: 14.5, y1: -14.5, z1: 11.0, r0: 2.8, r1: 1.0, cyanTip: true },
  ];
  for (const bc of bangCurves) {
    g.fillTube(26, (t) => {
      const curl = bc.cyanTip ? Math.sin(t * Math.PI) * -2.2 : Math.sin(t * Math.PI) * 1.4;
      return {
        x: bc.x0 + (bc.x1 - bc.x0) * t + curl * Math.sign(bc.x0 || 1) * 0.4,
        y: 13.5 + (bc.y1 - 13.5) * Math.pow(t, 0.92),
        z: bc.z0 + (bc.z1 - bc.z0) * t + Math.sin(t * Math.PI) * 1.8,
        rx: bc.r0 * (1 - 0.65 * t) + bc.r1 * t,
        ry: bc.r0 * (1 - 0.55 * t) + bc.r1 * t,
        rz: 1.6 * (1 - 0.4 * t),
      };
    }, (t, vx, vy) => {
      // Glossy anime halo specular band across bangs around t = 0.35..0.52!
      if (!bc.cyanTip && t > 0.34 && t < 0.50 && vy > 4) return PALETTE.hairSpec;
      if (bc.cyanTip && t > 0.72) return PALETTE.hairTip;
      if (t > 0.80) return PALETTE.hairMid;
      return t < 0.25 ? PALETTE.hairMain : PALETTE.hairMid;
    });
  }

  // Crisp glossy specular band across main crown bangs
  for (let x = -11; x <= 11; x++) {
    const sy = Math.round(7.5 + Math.cos(x * 0.22) * 1.2);
    for (let z = 12; z <= 17; z++) {
      if (g.has(x, sy, z)) g.set(x, sy, z, PALETTE.hairSpec);
      if (Math.abs(x) < 9 && g.has(x, sy + 1, z)) g.set(x, sy + 1, z, PALETTE.hairSpec);
    }
  }

  // Signature 'DS' Hairpin on her left brow hair (viewer right -> +X or viewer left -> -X as in portrait)
  // In live2d_file.png portrait, 'DS' pin sits on upper-left of bangs (x: -11..-6, y: 10..13)
  const dsPixels = [
    [-11, 12], [-11, 11], [-11, 10], [-10, 12], [-10, 10], [-9, 11], // D
    [-7, 12], [-6, 12], [-7, 11], [-6, 10], [-7, 10],                 // S
    [-11, 9], [-10, 9], [-9, 9], [-8, 9], [-7, 9], [-6, 9],           // Clip bar
  ];
  for (const [px, py] of dsPixels) {
    for (let z = 17; z >= 12; z--) {
      if (g.has(px, py, z)) {
        g.set(px, py, z + 1, py === 9 ? PALETTE.clipBlue : PALETTE.clipDark);
        break;
      }
    }
  }

  // Iconic Sweeping Curved Crescent Ahoge (arching over maid headband just like live2d_file.png!)
  g.fillTube(42, (t) => {
    const ang = -0.2 + t * 2.55;
    return {
      x: 1.5 - Math.sin(ang) * 9.5 - t * 3.5,
      y: 17.5 + Math.sin(t * Math.PI * 0.92) * 9.2 + t * 1.5,
      z: -1.0 + t * 2.5,
      rx: 1.5 * (1 - 0.68 * t),
      ry: 1.3 * (1 - 0.65 * t),
      rz: 1.2 * (1 - 0.65 * t),
    };
  }, (t) => (t > 0.6 ? PALETTE.hairSpec : t > 0.3 ? PALETTE.hairMid : PALETTE.hairMain));

  // Continuous 180-degree Scalloped White Maid Headdress Arch with Gold Piping!
  for (let a = -95; a <= 95; a += 3) {
    const rad = (a * Math.PI) / 180;
    const scallop = 1.0 + 0.55 * Math.cos(a * 0.42);
    const bx = Math.sin(rad) * 19.2;
    const by = 3.0 + Math.cos(rad) * 17.6;
    // Inner gold piping arc
    g.fillSphere(bx * 0.96, by * 0.96 + 0.4, -0.5, 1.3, PALETTE.goldBright);
    // Scalloped white lace frill arch hugging crown
    g.fillEllipsoid(bx * (1 + scallop * 0.045), by * (1 + scallop * 0.045) + 0.8, 0.2, 2.2, 2.2, 2.8, (vx, vy, vz) =>
      vz < -1.5 ? PALETTE.laceShade : PALETTE.laceWhite
    );
    // Outer gold trim edge
    if (Math.abs(a) % 6 === 0) {
      g.fillSphere(bx * 1.07, by * 1.07 + 1.0, 1.5, 0.75, PALETTE.gold);
    }
  }

  // Twin Sculpted Sky-Blue Ribbon Bows pinned prominently at temple headdress edges
  for (const side of [-1, 1]) {
    const bx = side * 19.0;
    const by = 4.2;
    const bz = 5.2;
    g.fillSphere(bx, by, bz, 1.5, PALETTE.bowSky);
    g.fillSphere(bx + side * 0.5, by, bz + 1.0, 0.9, PALETTE.goldBright);
    g.fillEllipsoid(bx - side * 1.9, by + 1.5, bz + 0.3, 2.2, 1.6, 1.2, PALETTE.bowSkyHi);
    g.fillEllipsoid(bx + side * 1.9, by + 1.1, bz + 0.2, 2.2, 1.6, 1.2, PALETTE.bowSky);
    g.fillTube(10, (t) => ({ x: bx - side * t * 1.3, y: by - t * 4.2, z: bz + 0.5, r: 1.05 - t * 0.3 }), PALETTE.bowSky);
    g.fillTube(10, (t) => ({ x: bx + side * t * 2.1, y: by - t * 3.8, z: bz + 0.1, r: 1.05 - t * 0.3 }), PALETTE.bowSkyHi);
  }

  // Sweeping Downward-Drooping Scalloped Whale Ear-Fins (`蓝背白腹褶皱耳鳍`)
  const earFins = [];
  for (const side of [-1, 1]) {
    const finGroup = new THREE.Group();
    finGroup.name = "ear-fin";
    finGroup.position.set(side * 18.2 * vSize, 2.0 * vSize, 2.5 * vSize);
    finGroup.userData.side = side;
    finGroup.userData.baseZ = 0;
    headCluster.add(finGroup);
    earFins.push(finGroup);

    const fg = new VoxelCanvas(vSize);
    fg.fillTube(30, (t) => {
      const feather = Math.sin(t * Math.PI * 5.0) * 0.72;
      return {
        x: side * (t * 13.0),
        y: -t * t * 4.6 - t * 2.0 + feather * 0.38,
        z: -t * 3.6,
        rx: 2.6 * (1 - 0.42 * t),
        ry: 2.5 * (1 - 0.32 * t) + feather * 0.28,
        rz: 1.7 * (1 - 0.38 * t),
      };
    }, (t, vx, vy, vz, dx, dy) => {
      if (dy < -0.15) {
        return Math.sin(t * 16) > 0.2 ? PALETTE.finShadow : PALETTE.finBelly;
      }
      return dy > 0.3 ? PALETTE.finTop : PALETTE.finMid;
    });
    const finMesh = fg.toInstancedMesh(finGroup, sharedGeo, sharedMat, `ear-fin-${side}`);
    if (finMesh) meshes.push(finMesh);
  }

  // Lush S-Curved Back Flowing Hair Cascade (`~7` flowing wavy curls starting seamlessly from crown!)
  const locks = [];
  const backHairGroup = new THREE.Group();
  backHairGroup.name = "hair-back-flow";
  backHairGroup.userData.lean = 0;
  backHairGroup.userData.phase = 0.5;
  headCluster.add(backHairGroup);
  locks.push(backHairGroup);

  const bh = new VoxelCanvas(vSize);
  const strands = [-15, -10.5, -5.5, 0, 5.5, 10.5, 15];
  strands.forEach((sx, sIdx) => {
    const len = 42 + (sIdx % 2) * 5;
    bh.fillTube(40, (t) => {
      const flare = (Math.abs(sx) / 15) * (t * t * 9.0);
      const wave = Math.sin(t * Math.PI * 2.2 + sIdx * 0.7) * 2.2;
      return {
        x: sx + Math.sign(sx || (sIdx - 3)) * flare + wave * 0.55,
        y: 12.0 - t * len,
        z: -12.0 - t * 6.5 + Math.cos(t * Math.PI * 2.0 + sIdx) * 1.6,
        rx: 4.8 * (1 - 0.52 * t) + 1.2,
        ry: 3.6 * (1 - 0.45 * t) + 1.0,
        rz: 3.0 * (1 - 0.45 * t),
      };
    }, (t, vx, vy, vz) => {
      if (t > 0.78) return PALETTE.hairTip;
      if (t > 0.56) return PALETTE.hairMid;
      return vz < -16 ? PALETTE.hairMain : PALETTE.hairDark;
    });
  });

  // Plus 2 long bouncy curly cheek/chest hair ringlets draping in front of shoulders
  for (const side of [-1, 1]) {
    bh.fillTube(34, (t) => ({
      x: side * (16.5 + Math.sin(t * Math.PI * 2.4) * 2.1 + t * 2.2),
      y: 2.0 - t * 31.0,
      z: 7.5 + Math.cos(t * Math.PI * 1.8) * 1.8,
      rx: 2.4 * (1 - 0.55 * t),
      ry: 2.2 * (1 - 0.5 * t),
      rz: 2.0 * (1 - 0.5 * t),
    }), (t) => (t > 0.72 ? PALETTE.hairTip : t > 0.4 ? PALETTE.hairMid : PALETTE.hairMain));
  }
  const bhMesh = bh.toInstancedMesh(backHairGroup, sharedGeo, sharedMat, "back-hair-flow");
  if (bhMesh) meshes.push(bhMesh);

  // Optional Extra Accessories per Variant (e.g. Chibi Iron-Rice Bowl or Cyber R1 Holographic Visor)
  if (isRice) {
    // Gleaming brushed-steel basin brimming with snowy steamed rice & golden fried egg on top of headdress
    for (let x = -11; x <= 11; x++) {
      for (let z = -11; z <= 11; z++) {
        const d = Math.hypot(x, z);
        if (d <= 8.5) g.set(x, 21, z, PALETTE.steelDark);
        if (d <= 9.5 && d >= 6.8) g.set(x, 22, z, PALETTE.steel);
        if (d <= 10.6 && d >= 7.5) g.set(x, 23, z, PALETTE.steel);
        if (d <= 11.4 && d >= 8.2) g.set(x, 24, z, PALETTE.steel);
        if (d <= 9.0) {
          const riceH = Math.round(23 + (1 - d / 9.5) * 4.2 + 0.5 * Math.sin(x * 1.3 + z));
          for (let ry = 22; ry <= riceH; ry++) g.set(x, ry, z, PALETTE.rice);
        }
      }
    }
    // Sunny egg + silver chopsticks peeking cleanly out
    g.fillEllipsoid(-1.5, 27.5, 1.5, 4.2, 0.9, 3.8, PALETTE.rice);
    g.fillEllipsoid(-1.5, 28.4, 1.5, 2.2, 1.1, 2.2, PALETTE.yolk);
    g.fillTube(14, (t) => ({ x: 4.5 + t * 5.0, y: 26 + t * 7.5, z: 2.0, r: 0.6 }), PALETTE.steel);
    g.fillTube(14, (t) => ({ x: 5.5 + t * 5.2, y: 25.5 + t * 7.2, z: 3.5, r: 0.55 }), PALETTE.steelDark);
  }

  // Bake crisp Head Mesh before attaching articulated Eyes/Pupils/Brows
  const headMesh = g.toInstancedMesh(headCluster, sharedGeo, sharedMat, "anime-head");
  if (headMesh) meshes.push(headMesh);

  // 3. High-Detail 11x12 Micro-Voxel Anime Eyes & Brows (pixel-art iris gradient + sparkle!)
  const eyes = [], pupils = [], brows = [], smile = [];
  const ve = 0.0082;
  const eyeCenterY = -2.2 * vSize;
  const eyeZ = 14.0 * vSize;

  // Pixel art template 11 wide x 10 tall for crisp jewel anime eyes (x: -5..5, y: -5..4)
  for (const side of [-1, 1]) {
    const eyePivot = new THREE.Group();
    eyePivot.name = "eye";
    eyePivot.position.set(side * 6.9 * vSize, eyeCenterY, eyeZ);
    headCluster.add(eyePivot);
    eyes.push(eyePivot);

    const ec = new VoxelCanvas(ve);
    // Sclera & upper curved eyelashes (upper shadow lid + wing curl)
    for (let px = -5; px <= 5; px++) {
      for (let py = -4; py <= 3; py++) {
        const edge = Math.abs(px) === 5 && (py === -4 || py === 3);
        if (!edge) ec.set(px, py, 0, py >= 2 ? PALETTE.eyeWhiteShade : PALETTE.eyeWhite);
      }
    }
    // Curved dark thick upper lash + outer wing flare + warm inner crease
    for (let px = -5; px <= 5; px++) {
      const arch = px * px <= 9 ? 4 : 3;
      ec.set(px, arch, 1, PALETTE.eyeLash);
      if (Math.abs(px) <= 4) ec.set(px, arch + 1, 1, PALETTE.eyeLash);
    }
    ec.set(side * 6, 3, 1, PALETTE.eyeLashWarm);
    ec.set(side * 6, 2, 1, PALETTE.eyeLashWarm);
    ec.set(side * 7, 3, 1, PALETTE.eyeLash);

    const eyeMesh = ec.toInstancedMesh(eyePivot, sharedGeo, sharedMat, `eye-${side}`, { aoStrength: 0.0, enableShadows: false });
    if (eyeMesh) meshes.push(eyeMesh);

    // Moving Multi-Color Ocean-Jewel Iris Pupil Group!
    const pupilPivot = new THREE.Group();
    pupilPivot.name = "pupil";
    pupilPivot.position.set(0, 0, ve * 1.1);
    eyePivot.add(pupilPivot);
    pupils.push(pupilPivot);

    const pc = new VoxelCanvas(ve);
    for (let px = -3; px <= 3; px++) {
      for (let py = -4; py <= 3; py++) {
        const d2 = (px / 3.4) ** 2 + ((py + 0.5) / 4.2) ** 2;
        if (d2 <= 1.05) {
          let col = PALETTE.irisMid;
          if (py >= 1) col = PALETTE.irisTop;
          else if (py <= -3) col = PALETTE.irisAqua;
          else if (py === -2) col = PALETTE.irisGlow;
          if (Math.abs(px) <= 1 && py >= -1 && py <= 1) col = PALETTE.pupilDark;
          pc.set(px, py, 0, col);
        }
      }
    }
    // Bright white anime specular highlights (large top-left glint + lower right diamond twinkle)
    pc.set(-2, 2, 1, PALETTE.sparkle);
    pc.set(-1, 2, 1, PALETTE.sparkle);
    pc.set(-2, 1, 1, PALETTE.sparkle);
    pc.set(2, -2, 1, PALETTE.sparkle);
    pc.set(0, -3, 1, PALETTE.irisAqua);

    const pupilMesh = pc.toInstancedMesh(pupilPivot, sharedGeo, sharedMat, `pupil-${side}`, { aoStrength: 0.0, enableShadows: false });
    if (pupilMesh) meshes.push(pupilMesh);

    // Delicate thin eyebrow arc pushed cleanly onto front brow layer
    const browPivot = new THREE.Group();
    browPivot.name = "brow";
    browPivot.position.set(side * 6.9 * vSize, 5.4 * vSize, eyeZ + 0.022);
    headCluster.add(browPivot);
    brows.push(browPivot);

    const bcCanvas = new VoxelCanvas(ve);
    for (let px = -4; px <= 4; px++) {
      const yOff = Math.abs(px) >= 3 ? 0 : 1;
      bcCanvas.set(px, yOff, 0, PALETTE.hairDeep);
    }
    const browMesh = bcCanvas.toInstancedMesh(browPivot, sharedGeo, sharedMat, `brow-${side}`, { aoStrength: 0.0, enableShadows: false, receiveShadows: false });
    if (browMesh) meshes.push(browMesh);
  }

  // Translucent Holographic Cyber Visor Overlay for Cyber-R1 variant
  if (isCyber) {
    const visorMat = new THREE.MeshStandardMaterial({
      color: PALETTE.visor,
      transparent: true,
      opacity: 0.56,
      roughness: 0.15,
      emissive: 0x1ba8f5,
      emissiveIntensity: 0.65,
    });
    const vg = new THREE.Mesh(sharedGeo, visorMat);
    vg.position.set(0, eyeCenterY + 0.005, eyeZ + 0.032);
    vg.scale.set(0.38, 0.105, 0.02);
    vg.rotation.x = 0.06;
    vg.userData.station = "resident";
    headCluster.add(vg);
    meshes.push(vg);
  }

  // Plush Whale Hoodie Overlay for Cozy-Hoodie variant
  if (isHoodie) {
    const hc = new VoxelCanvas(vSize);
    for (let x = -22; x <= 22; x++) {
      for (let y = -10; y <= 23; y++) {
        for (let z = -22; z <= 14; z++) {
          const r2 = (x / 21.5) ** 2 + ((y - 3) / 18.5) ** 2 + ((z + 4) / 17.5) ** 2;
          if (r2 <= 1.0 && r2 >= 0.72 && !(z > 6 && y < 12 && Math.abs(x) < 16)) {
            hc.set(x, y, z, z > 10 ? PALETTE.laceWhite : PALETTE.bowSky);
          }
        }
      }
    }
    for (const side of [-1, 1]) {
      hc.fillEllipsoid(side * 12, 20, 4, 2.4, 2.4, 1.5, PALETTE.laceWhite);
      hc.fillSphere(side * 12, 20, 5.4, 1.1, PALETTE.navyDark);
    }
    const hMesh = hc.toInstancedMesh(headCluster, sharedGeo, sharedMat, "whale-hoodie");
    if (hMesh) meshes.push(hMesh);
  }

  return { eyes, pupils, brows, smile, locks, earFins };
}

export function buildMaidDressAndBody(hips, body, opts, sharedGeo, sharedMat, meshes) {
  const { isChibi, isCyber, isHoodie } = opts;
  const vSize = 0.0138;
  const tc = new VoxelCanvas(vSize);

  // 1. Sculpted Upper Maid Bodice (slender anime silhouette, stand-up white collar, navy corset, ruffled apron bib)
  const topH = isChibi ? 24 : 26;
  for (let y = 0; y <= topH; y++) {
    const frac = y / topH;
    // Slight hourglass corset waist narrowing around y=4..9, widening smoothly to shoulders
    const taper = frac < 0.35 ? 1.0 - frac * 0.25 : 0.91 + (frac - 0.35) * 0.32;
    const rx = 10.2 * taper;
    const rz = 6.8 * taper;
    for (let x = -13; x <= 13; x++) {
      for (let z = -9; z <= 9; z++) {
        if ((x / rx) ** 2 + (z / rz) ** 2 <= 1.0) {
          let col = isHoodie ? PALETTE.bowSkyHi : PALETTE.navyMain;
          // Crisp White Stand-up Collar + Neck Skin
          if (frac > 0.88) {
            col = Math.hypot(x / 5.5, z / 5.0) <= 0.78 ? PALETTE.skin : PALETTE.laceWhite;
          }
          else if (z > 0 && Math.abs(x) <= 4.5 + (1 - frac) * 1.5) {
            // Crisp white ruffled maid apron bib + subtle lace frill edge!
            const onEdge = Math.abs(x) >= 3.8 + (1 - frac) * 1.5;
            col = onEdge && (y & 1) === 0 ? PALETTE.laceShade : PALETTE.laceWhite;
          }
          else if (frac < 0.14) {
            // Waist apron belt band
            col = isHoodie ? PALETTE.laceWhite : PALETTE.laceWhite;
          }
          tc.set(x, y, z, col);
        }
      }
    }
  }
  // White collar center dark button dot & gold trim
  tc.set(0, Math.round(topH * 0.89), 6, PALETTE.navyDark);

  // Sculpted Navy & Gold-Piped Maid Chest Bow + Diamond Faceted Sapphire Crystal Brooch!
  if (!isHoodie) {
    const by = Math.round(topH * 0.74);
    const bz = 7;
    // Wing loops left & right
    for (const side of [-1, 1]) {
      tc.fillEllipsoid(side * 4.5, by + 0.5, bz, 3.6, 2.3, 1.3, (x, y, z, dx, dy) =>
        Math.abs(dy) > 0.65 || Math.abs(dx) > 0.72 ? PALETTE.gold : PALETTE.navyDark
      );
      tc.fillTube(10, (t) => ({ x: side * (1.5 + t * 2.5), y: by - t * 5.2, z: bz + 0.3, rx: 1.4 - t * 0.3, ry: 1.2, rz: 0.7 }), (t, vx, vy, vz, dx) =>
        Math.abs(dx) > 0.6 ? PALETTE.gold : PALETTE.navyMain
      );
    }
    // Diamond faceted glowing sapphire crystal gem in center!
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (Math.abs(dx) + Math.abs(dy) <= 2) {
          const border = Math.abs(dx) + Math.abs(dy) === 2;
          tc.set(dx, by + dy, bz + 2, border ? PALETTE.goldBright : (dy > 0 ? PALETTE.gemGlow : PALETTE.gemDeep));
        }
      }
    }
  }

  // Puffed Scalloped White Maid Shoulder Frills (`泡泡白花边肩饰`)!
  for (const side of [-1, 1]) {
    for (let a = -60; a <= 70; a += 15) {
      const r = (a * Math.PI) / 180;
      const fx = side * (9.5 + Math.cos(r) * 3.5);
      const fy = topH - 2.5 + Math.sin(r) * 3.0;
      tc.fillEllipsoid(fx, fy, 0, 2.2, 1.8, 4.2, (x, y) => (y < fy - 0.5 ? PALETTE.laceShade : PALETTE.laceWhite));
    }
  }

  // Neck extending smoothly up into head
  tc.fillEllipsoid(0, topH + 3, 0, 4.2, 4.0, 4.0, (x, y) => (y < topH + 1.5 ? PALETTE.skinShade : PALETTE.skin));

  const torsoMesh = tc.toInstancedMesh(body, sharedGeo, sharedMat, "maid-torso");
  if (torsoMesh) meshes.push(torsoMesh);

  // 2. Flared Pleated Maid Bell Skirt + Whale Emblem Apron + Lace Petticoat (split for sit clearance!)
  const skirtFront = new THREE.Group();
  skirtFront.name = "skirt-front";
  skirtFront.position.set(0, 0.115, 0);
  skirtFront.userData.baseX = 0;
  skirtFront.userData.sitX = -0.62;
  hips.add(skirtFront);

  const skirtBack = new THREE.Group();
  skirtBack.name = "skirt-back";
  skirtBack.position.set(0, 0.115, 0);
  skirtBack.userData.baseX = 0;
  skirtBack.userData.sitX = 0.08;
  hips.add(skirtBack);

  const sf = new VoxelCanvas(vSize);
  const sb = new VoxelCanvas(vSize);

  // Skirt shell: dense 160-step solid pleated bell skirt + gap-free white apron!
  for (let y = 0; y >= -23; y--) {
    const f = -y / 23; // 0 waist -> 1 hem
    const rBaseX = 10.5 + Math.pow(f, 0.85) * 11.5;
    const rBaseZ = 7.5 + Math.pow(f, 0.85) * 11.5;
    const steps = 160;
    for (let s = 0; s < steps; s++) {
      const th = (s / steps) * Math.PI * 2;
      const pleat = Math.cos(th * 14) * (0.25 + 0.75 * f);
      const rx = rBaseX + pleat;
      const rz = rBaseZ + pleat;
      const px = Math.round(Math.sin(th) * rx);

      for (const dr of [0, -1]) {
        const vx = Math.round(Math.sin(th) * (rx + dr));
        const vz = Math.round(Math.cos(th) * (rz + dr));
        let col = PALETTE.navyDark;
        if (Math.cos(th * 14) > 0.2) col = PALETTE.navyMain;
        if (y <= -18 && y >= -19) col = PALETTE.gold;
        if (y <= -21) {
          const ruffle = Math.sin(th * 16) > -0.25;
          if (y === -23 && !ruffle) continue;
          col = (s & 2) === 0 ? PALETTE.laceShade : PALETTE.laceWhite;
        }
        const onFront = Math.cos(th) > 0 && Math.abs(Math.sin(th)) < 0.72;
        if (onFront && y >= -17 && dr === 0) {
          for (const ar of [1.0, 1.8]) {
            const apX = Math.round(Math.sin(th) * (rx + ar));
            const apZ = Math.round(Math.cos(th) * (rz + ar));
            const hemWave = y === -17 && Math.abs(Math.sin(th * 22)) > 0.5;
            let apCol = y === -17 || hemWave ? PALETTE.laceShade : PALETTE.laceWhite;
            if (Math.abs(px) <= 4 && y <= -7 && y >= -13) {
              const wy = y + 10;
              if (wy === 2 && Math.abs(px) <= 1) apCol = PALETTE.bowSkyHi;
              else if (wy >= -2 && wy <= 1 && Math.abs(px) <= 3) {
                apCol = wy === -2 ? PALETTE.laceShade : PALETTE.bowSky;
                if (wy === 0 && px === -1) apCol = PALETTE.navyDark;
              }
              if (px === 4 && (wy === 0 || wy === 1)) apCol = PALETTE.bowSkyHi;
            }
            sf.set(apX, y, apZ, apCol);
          }
        }
        if (vz >= -1) sf.set(vx, y, vz, col);
        else sb.set(vx, y, vz, col);
      }
    }
  }
  // Twin Golden Mini Waist Bows on front hips + Large Crisp White Back Waist Bow!
  for (const side of [-1, 1]) {
    sb.fillSphere(side * 9.5, -1, -2.5, 1.3, PALETTE.goldBright);
  }
  // Large back white maid bow (`z ~ -9`)
  sb.fillSphere(0, -1.5, -9.5, 2.0, PALETTE.laceWhite);
  for (const side of [-1, 1]) {
    sb.fillEllipsoid(side * 4.2, -0.8, -9.2, 3.2, 2.2, 1.3, PALETTE.laceWhite);
    sb.fillTube(10, (t) => ({ x: side * (1.5 + t * 2.2), y: -2.0 - t * 5.0, z: -9.5, rx: 1.2, ry: 1.2, rz: 0.7 }), PALETTE.laceShade);
  }

  // Shorts bloomers right inside hips (`hips` direct)
  const hc = new VoxelCanvas(vSize);
  hc.fillEllipsoid(0, 3, 0, 10.5, 6.5, 7.5, PALETTE.laceWhite);
  const hipMesh = hc.toInstancedMesh(hips, sharedGeo, sharedMat, "bloomers");
  if (hipMesh) meshes.push(hipMesh);

  const sfMesh = sf.toInstancedMesh(skirtFront, sharedGeo, sharedMat, "skirt-front-mesh");
  if (sfMesh) meshes.push(sfMesh);
  const sbMesh = sb.toInstancedMesh(skirtBack, sharedGeo, sharedMat, "skirt-back-mesh");
  if (sbMesh) meshes.push(sbMesh);

  // 3. Smooth Curving Multi-Segment Whale Tail (`大肥鱼尾` sweeping out & around left side!)
  const tailRoot = new THREE.Group();
  tailRoot.name = "whale-tail-root";
  tailRoot.position.set(0, 0.03, -0.10);
  hips.add(tailRoot);

  const tailSegments = [];
  const segSpecs = [
    { len: 0.16, r0: 6.2, r1: 5.5, pitch: -0.22 },
    { len: 0.17, r0: 5.5, r1: 4.3, pitch: 0.05 },
    { len: 0.16, r0: 4.3, r1: 3.1, pitch: 0.22 },
    { len: 0.14, r0: 3.1, r1: 2.2, pitch: 0.26 },
  ];
  let tp = tailRoot;
  for (let i = 0; i < segSpecs.length; i++) {
    const sp = segSpecs[i];
    const seg = new THREE.Group();
    seg.name = `tail-seg-${i}`;
    seg.position.set(0, 0, i === 0 ? 0 : -segSpecs[i - 1].len * 0.85);
    seg.userData.basePitch = sp.pitch;
    seg.userData.phase = i * 0.7;
    tp.add(seg);
    tailSegments.push(seg);

    const ts = new VoxelCanvas(vSize);
    const nSteps = 14;
    ts.fillTube(nSteps, (t) => {
      const r = sp.r0 * (1 - t) + sp.r1 * t;
      return { x: 0, y: 0, z: -(t * sp.len) / vSize, rx: r, ry: r * 0.86, rz: 1.8 };
    }, (t, vx, vy, vz, dx, dy) => {
      if (dy < -0.15) return PALETTE.tailBelly;
      return i >= 2 ? PALETTE.tailMid : PALETTE.tailTop;
    });
    const tm = ts.toInstancedMesh(seg, sharedGeo, sharedMat, `tail-mesh-${i}`);
    if (tm) meshes.push(tm);
    tp = seg;
  }

  // Broad Sculpted Heart/Two-Lobed Translucent-Blue Whale Fluke (`大肥鱼圆润双叶尾鳍`)!
  const fluke = new THREE.Group();
  fluke.name = "tail-fluke";
  fluke.position.set(0, 0, -segSpecs[segSpecs.length - 1].len * 0.82);
  fluke.userData.basePitch = 0.16;
  fluke.userData.phase = 3.0;
  tp.add(fluke);
  tailSegments.push(fluke);

  const fl = new VoxelCanvas(vSize);
  for (const side of [-1, 1]) {
    fl.fillTube(24, (t) => ({
      x: side * (t * 14.5),
      y: Math.sin(t * Math.PI) * 0.4,
      z: -t * 10.5 - Math.sin(t * Math.PI) * 3.0,
      rx: 3.4 * Math.sin(0.25 + t * Math.PI * 0.68),
      ry: 1.45 * (1 - 0.35 * t),
      rz: 3.0 * Math.sin(0.25 + t * Math.PI * 0.68),
    }), (t, vx, vy, vz, dx, dy) => {
      if (dy < -0.25) return PALETTE.tailBelly;
      return t > 0.55 ? PALETTE.tailCyan : PALETTE.tailMid;
    });
  }
  const flMesh = fl.toInstancedMesh(fluke, sharedGeo, sharedMat, "tail-fluke-mesh");
  if (flMesh) meshes.push(flMesh);

  // 4. Tapered Sculpted Arms (`shoulder -> elbow -> hand`) & Legs (`hip -> knee -> ankle` matching IK)
  const arms = [], elbows = [], hands = [], legs = [], knees = [], ankles = [];
  const topAnchorY = topH * vSize;

  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 0.165, topAnchorY - 0.04, 0);
    body.add(arm);
    arms.push(arm);

    const ac = new VoxelCanvas(vSize);
    ac.fillTube(14, (t) => ({
      x: 0, y: -t * 14.5, z: 0,
      rx: 3.3 - t * 0.6, ry: 2.0, rz: 3.3 - t * 0.6,
    }), (t) => (t < 0.2 ? PALETTE.laceWhite : PALETTE.navyMain));
    const am = ac.toInstancedMesh(arm, sharedGeo, sharedMat, `upper-arm-${side}`);
    if (am) meshes.push(am);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.20, 0);
    arm.add(elbow);
    elbows.push(elbow);

    const ec = new VoxelCanvas(vSize);
    ec.fillTube(14, (t) => ({
      x: 0, y: -t * 13.5, z: 0,
      rx: t > 0.78 ? 3.5 : 2.8, ry: 1.8, rz: t > 0.78 ? 3.5 : 2.8,
    }), (t) => {
      if (t > 0.78) return PALETTE.laceWhite; // ruffled white cuff
      if (t > 0.66 && t <= 0.74) return PALETTE.gold; // delicate gold wrist trim
      return PALETTE.navyMain;
    });
    const em = ec.toInstancedMesh(elbow, sharedGeo, sharedMat, `forearm-${side}`);
    if (em) meshes.push(em);

    const hand = new THREE.Group();
    hand.position.set(0, -0.21, 0.005);
    elbow.add(hand);
    hands.push(hand);

    const hnc = new VoxelCanvas(vSize);
    hnc.fillEllipsoid(0, 0, 0, 2.7, 3.0, 2.9, PALETTE.skin);
    hnc.fillSphere(-side * 2.2, 0.5, 1.0, 1.4, PALETTE.skin); // cute little thumb
    const hnm = hnc.toInstancedMesh(hand, sharedGeo, sharedMat, `hand-${side}`);
    if (hnm) meshes.push(hnm);

    // Legs (`0.37` thigh + `0.33` calf + `0.06` sole = exact `0.76` desk/floor IK!)
    const leg = new THREE.Group();
    leg.position.set(side * 0.095, 0, 0);
    hips.add(leg);
    legs.push(leg);

    const lc = new VoxelCanvas(vSize);
    lc.fillTube(18, (t) => ({
      x: 0, y: -t * 26.5, z: 0,
      rx: 3.9 - t * 0.7, ry: 2.2, rz: 4.1 - t * 0.7,
    }), PALETTE.skin);
    const lm = lc.toInstancedMesh(leg, sharedGeo, sharedMat, `thigh-${side}`, { aoStrength: 0.002, receiveShadows: false });
    if (lm) meshes.push(lm);

    const knee = new THREE.Group();
    knee.position.set(0, -0.37, 0);
    leg.add(knee);
    knees.push(knee);

    const kc = new VoxelCanvas(vSize);
    kc.fillTube(18, (t) => ({
      x: 0, y: -t * 24.0, z: 0,
      rx: 3.3 - t * 0.4, ry: 2.0, rz: 3.4 - t * 0.4,
    }), (t) => (t < 0.25 ? PALETTE.skin : t < 0.34 ? PALETTE.laceShade : PALETTE.laceWhite));
    const km = kc.toInstancedMesh(knee, sharedGeo, sharedMat, `calf-${side}`, { aoStrength: 0.004, receiveShadows: false });
    if (km) meshes.push(km);

    const ankle = new THREE.Group();
    ankle.position.set(0, -0.33, 0);
    knee.add(ankle);
    ankles.push(ankle);

    // Rounded Mary-Jane Shoes with white socks peek & shoe strap
    const sc = new VoxelCanvas(vSize);
    sc.fillEllipsoid(0, 0, 2.6, 4.4, 3.2, 6.8, (x, y, z) => {
      if (y > 1.0 && z < 3.5 && z > -2.0) return PALETTE.laceWhite;
      if (y < -2.1) return PALETTE.laceShade; // slim cream sole
      return PALETTE.navyDark;
    });
    // Crisp Mary-Jane top strap + gold buckle dot
    sc.fillBox(-3, 2, 1, 3, 2, 2, PALETTE.navyDark);
    sc.set(side * 3, 2, 1, PALETTE.goldBright);
    const sm = sc.toInstancedMesh(ankle, sharedGeo, sharedMat, `shoe-${side}`);
    if (sm) meshes.push(sm);
  }

  return {
    skirtPanels: [skirtFront, skirtBack],
    tailRoot,
    tailSegments,
    arms,
    elbows,
    hands,
    legs,
    knees,
    ankles,
  };
}
