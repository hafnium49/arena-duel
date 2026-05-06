import * as THREE from 'three';

// ============================================================
// Arena Duel — a 3D first-person shooter against an AI opponent
// Controls: arrow keys to move/turn, space to shoot, R to reload.
// ============================================================

const ARENA_HALF = 25;          // arena spans -25..25 on x,z
const WALL_HEIGHT = 6;
const PLAYER_EYE_HEIGHT = 1.7;
const PLAYER_RADIUS = 0.4;
const ENEMY_RADIUS = 0.5;
const ENEMY_HEIGHT = 1.85;
const PLAYER_MAX_HEALTH = 100;
const ENEMY_MAX_HEALTH = 150;
const PLAYER_MOVE_SPEED = 6.5;
const PLAYER_TURN_SPEED = 2.4;        // radians per second
const ENEMY_MOVE_SPEED = 4.4;
const PLAYER_DAMAGE = 20;
const ENEMY_DAMAGE = 14;
const PLAYER_FIRE_COOLDOWN = 0.18;
const ENEMY_FIRE_COOLDOWN_BURST = 0.12;   // between shots within a burst
const ENEMY_FIRE_COOLDOWN_PAUSE = 0.65;   // between bursts
const ENEMY_BURST_MIN = 2;
const ENEMY_BURST_MAX = 3;
const ENEMY_AIM_INACCURACY = 0.045;       // radians
const ENEMY_LEAD_TIME = 0.18;             // seconds — predicts player movement
const MAGAZINE_SIZE = 12;
const RELOAD_TIME = 1.4;
const MAX_RANGE = 80;

// ============================================================
// Renderer / scene / camera
// ============================================================
const canvas = document.getElementById('game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1020);
scene.fog = new THREE.Fog(0x0b1020, 30, 80);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 200);

function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
}
resize();
window.addEventListener('resize', resize);

// ============================================================
// Lighting
// ============================================================
scene.add(new THREE.AmbientLight(0x404a66, 0.55));

const hemi = new THREE.HemisphereLight(0x88aaff, 0x202030, 0.4);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xffe9c4, 1.2);
sun.position.set(20, 35, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -ARENA_HALF - 5;
sun.shadow.camera.right = ARENA_HALF + 5;
sun.shadow.camera.top = ARENA_HALF + 5;
sun.shadow.camera.bottom = -ARENA_HALF - 5;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0008;
scene.add(sun);

// Punchy accent fill from the opposite side
const fill = new THREE.DirectionalLight(0x4f7bff, 0.35);
fill.position.set(-20, 25, -15);
scene.add(fill);

// ============================================================
// Arena geometry
// Walls and cover are tracked as axis-aligned obstacles for
// movement collision and bullet raycasting.
// ============================================================
const obstacles = [];        // { box: THREE.Box3, mesh }
const colliderMeshes = [];   // for raycasting

function addObstacle(mesh) {
    mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(mesh);
    obstacles.push({ box, mesh });
    colliderMeshes.push(mesh);
}

// Floor
const floorGeo = new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2, 1, 1);
const floorMat = new THREE.MeshStandardMaterial({
    color: 0x2a3245,
    roughness: 0.9,
    metalness: 0.05,
});
const floor = new THREE.Mesh(floorGeo, floorMat);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

// Subtle grid overlay for spatial cues
const grid = new THREE.GridHelper(ARENA_HALF * 2, 20, 0x4f6b9a, 0x2a3a55);
grid.position.y = 0.01;
scene.add(grid);

// Ceiling (non-collidable; bullets can pass over since walls are tall enough)
const ceilGeo = new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2);
const ceilMat = new THREE.MeshStandardMaterial({ color: 0x10162a, roughness: 1.0 });
const ceiling = new THREE.Mesh(ceilGeo, ceilMat);
ceiling.rotation.x = Math.PI / 2;
ceiling.position.y = WALL_HEIGHT;
scene.add(ceiling);

// Walls
const wallMat = new THREE.MeshStandardMaterial({
    color: 0x3b465e,
    roughness: 0.8,
    metalness: 0.1,
});

function buildWall(width, depth, x, z) {
    const geo = new THREE.BoxGeometry(width, WALL_HEIGHT, depth);
    const mesh = new THREE.Mesh(geo, wallMat);
    mesh.position.set(x, WALL_HEIGHT / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    addObstacle(mesh);
    return mesh;
}

const WT = 1; // wall thickness
buildWall(ARENA_HALF * 2 + WT * 2, WT, 0,  ARENA_HALF + WT / 2); // north
buildWall(ARENA_HALF * 2 + WT * 2, WT, 0, -ARENA_HALF - WT / 2); // south
buildWall(WT, ARENA_HALF * 2 + WT * 2,  ARENA_HALF + WT / 2, 0); // east
buildWall(WT, ARENA_HALF * 2 + WT * 2, -ARENA_HALF - WT / 2, 0); // west

// Cover obstacles arranged for tactical play
const coverMat = new THREE.MeshStandardMaterial({
    color: 0x6b7896,
    roughness: 0.6,
    metalness: 0.2,
});
const accentMat = new THREE.MeshStandardMaterial({
    color: 0xff7a4a,
    roughness: 0.5,
    metalness: 0.1,
    emissive: 0x331300,
    emissiveIntensity: 0.4,
});

function buildCover(width, height, depth, x, z, accent = false) {
    const geo = new THREE.BoxGeometry(width, height, depth);
    const mesh = new THREE.Mesh(geo, accent ? accentMat : coverMat);
    mesh.position.set(x, height / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    addObstacle(mesh);
    return mesh;
}

// Central pillar
buildCover(2, 4.5, 2, 0, 0, true);
// Outer cover blocks
buildCover(4, 2.0, 1.2,  10, -8);
buildCover(4, 2.0, 1.2, -10,  8);
buildCover(1.2, 2.5, 4,  -12, -10);
buildCover(1.2, 2.5, 4,   12,  10);
buildCover(3, 1.5, 3,    -6,  -2);
buildCover(3, 1.5, 3,     6,   2);
buildCover(2, 3.0, 2,    16,  -4);
buildCover(2, 3.0, 2,   -16,   4);

// ============================================================
// Player (the camera)
// ============================================================
const player = {
    pos: new THREE.Vector3(-ARENA_HALF + 4, PLAYER_EYE_HEIGHT, -ARENA_HALF + 4),
    prevPos: new THREE.Vector3(-ARENA_HALF + 4, PLAYER_EYE_HEIGHT, -ARENA_HALF + 4),
    vel: new THREE.Vector3(),    // smoothed instantaneous velocity (used for AI lead-aim)
    yaw: Math.PI / 4,            // facing roughly toward arena center at start
    pitch: 0,
    health: PLAYER_MAX_HEALTH,
    ammo: MAGAZINE_SIZE,
    reloadT: 0,
    fireCooldown: 0,
    shotsFired: 0,
    hitsLanded: 0,
    // damage direction indicator
    damageFromDir: 0,            // world-space yaw of last attacker direction
    damageIndicatorTimer: 0,
};

camera.rotation.order = 'YXZ';

// ============================================================
// Enemy — armored mech-like soldier built out of stacked primitives.
// Hierarchy:
//   enemyGroup
//   └─ enemyRoot (whole-body pivot for idle sway / death tilt)
//      ├─ lowerBody (hip + animated legs)
//      └─ upperBody (torso, head, arms, weapon)
// ============================================================
const enemyGroup = new THREE.Group();
scene.add(enemyGroup);

const enemyRoot = new THREE.Group();
enemyGroup.add(enemyRoot);

// Materials
const enemyArmorMat = new THREE.MeshStandardMaterial({
    color: 0x9a1f1f,
    roughness: 0.5,
    metalness: 0.35,
    emissive: 0x330404,
    emissiveIntensity: 0.5,
});
const enemyArmorDarkMat = new THREE.MeshStandardMaterial({
    color: 0x4a1010,
    roughness: 0.6,
    metalness: 0.4,
});
const enemyMetalMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f3a,
    roughness: 0.35,
    metalness: 0.85,
});
const enemyJointMat = new THREE.MeshStandardMaterial({
    color: 0x141821,
    roughness: 0.3,
    metalness: 0.7,
});
const enemyVisorMat = new THREE.MeshStandardMaterial({
    color: 0xff3030,
    emissive: 0xff3030,
    emissiveIntensity: 2.4,
    roughness: 0.25,
});
const enemyTrimMat = new THREE.MeshStandardMaterial({
    color: 0xff5a3a,
    emissive: 0xff5a3a,
    emissiveIntensity: 1.6,
    roughness: 0.3,
});
const enemyWeaponMat = new THREE.MeshStandardMaterial({
    color: 0x1a1d24,
    roughness: 0.3,
    metalness: 0.9,
});
const enemyWeaponAccentMat = new THREE.MeshStandardMaterial({
    color: 0xff7a3a,
    emissive: 0xff5a1a,
    emissiveIntensity: 1.4,
    roughness: 0.3,
});

function addPart(parent, geometry, material, x, y, z, opts = {}) {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    if (opts.rx) m.rotation.x = opts.rx;
    if (opts.ry) m.rotation.y = opts.ry;
    if (opts.rz) m.rotation.z = opts.rz;
    if (opts.scale) m.scale.setScalar(opts.scale);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
}

// ---------- Lower body ----------
const lowerBody = new THREE.Group();
lowerBody.position.y = 0.0;
enemyRoot.add(lowerBody);

// Hip plate
addPart(lowerBody, new THREE.BoxGeometry(0.7, 0.35, 0.55), enemyArmorDarkMat, 0, 1.0, 0);
// Belt accent
addPart(lowerBody, new THREE.BoxGeometry(0.74, 0.06, 0.58), enemyTrimMat, 0, 0.92, 0);

// Legs — each leg is a small group that pivots at the hip
function buildLeg(side) {
    const leg = new THREE.Group();
    leg.position.set(0.18 * side, 0.95, 0);
    // Thigh
    addPart(leg, new THREE.CylinderGeometry(0.13, 0.11, 0.5, 12), enemyArmorMat, 0, -0.25, 0);
    // Knee joint
    addPart(leg, new THREE.SphereGeometry(0.13, 12, 10), enemyJointMat, 0, -0.5, 0);
    // Shin
    addPart(leg, new THREE.CylinderGeometry(0.11, 0.13, 0.45, 12), enemyMetalMat, 0, -0.74, 0);
    // Knee armor plate (front)
    addPart(leg, new THREE.BoxGeometry(0.22, 0.18, 0.16), enemyArmorMat, 0, -0.5, 0.10);
    // Foot
    addPart(leg, new THREE.BoxGeometry(0.26, 0.10, 0.42), enemyMetalMat, 0, -0.97, 0.05);
    // Toe accent
    addPart(leg, new THREE.BoxGeometry(0.24, 0.04, 0.05), enemyTrimMat, 0, -0.965, 0.25);
    return leg;
}
const enemyLeftLeg = buildLeg(-1);
const enemyRightLeg = buildLeg(1);
lowerBody.add(enemyLeftLeg);
lowerBody.add(enemyRightLeg);

// ---------- Upper body ----------
const upperBody = new THREE.Group();
upperBody.position.y = 0;
enemyRoot.add(upperBody);

// Torso (chest plate)
addPart(upperBody, new THREE.BoxGeometry(0.78, 0.7, 0.5), enemyArmorMat, 0, 1.55, 0);
// Lower torso taper
addPart(upperBody, new THREE.BoxGeometry(0.7, 0.2, 0.5), enemyArmorDarkMat, 0, 1.18, 0);
// Chest stripe
addPart(upperBody, new THREE.BoxGeometry(0.12, 0.5, 0.04), enemyTrimMat, 0, 1.55, 0.27);
// Chest cross-bar (forms a glowing X across the chest)
addPart(upperBody, new THREE.BoxGeometry(0.5, 0.06, 0.04), enemyTrimMat, 0, 1.55, 0.27, { rz: 0.45 });
addPart(upperBody, new THREE.BoxGeometry(0.5, 0.06, 0.04), enemyTrimMat, 0, 1.55, 0.27, { rz: -0.45 });
// Sternum core (small glowing block)
addPart(upperBody, new THREE.BoxGeometry(0.16, 0.16, 0.06), enemyVisorMat, 0, 1.55, 0.28);

// Backpack / fuel pack
addPart(upperBody, new THREE.BoxGeometry(0.55, 0.55, 0.22), enemyMetalMat, 0, 1.55, -0.28);
// Twin exhaust pipes on backpack
addPart(upperBody, new THREE.CylinderGeometry(0.06, 0.07, 0.32, 10), enemyJointMat, -0.18, 1.85, -0.36);
addPart(upperBody, new THREE.CylinderGeometry(0.06, 0.07, 0.32, 10), enemyJointMat,  0.18, 1.85, -0.36);
// Glowing exhaust nozzles
addPart(upperBody, new THREE.CylinderGeometry(0.05, 0.05, 0.04, 10), enemyTrimMat, -0.18, 2.02, -0.36);
addPart(upperBody, new THREE.CylinderGeometry(0.05, 0.05, 0.04, 10), enemyTrimMat,  0.18, 2.02, -0.36);

// Shoulder pauldrons
addPart(upperBody, new THREE.BoxGeometry(0.36, 0.36, 0.5), enemyArmorMat, -0.55, 1.78, 0);
addPart(upperBody, new THREE.BoxGeometry(0.36, 0.36, 0.5), enemyArmorMat,  0.55, 1.78, 0);
// Pauldron studs
addPart(upperBody, new THREE.BoxGeometry(0.4, 0.06, 0.5), enemyTrimMat, -0.55, 1.93, 0);
addPart(upperBody, new THREE.BoxGeometry(0.4, 0.06, 0.5), enemyTrimMat,  0.55, 1.93, 0);
// Spike on each pauldron (gives an aggressive silhouette)
addPart(upperBody, new THREE.ConeGeometry(0.07, 0.32, 6), enemyJointMat, -0.55, 2.10, 0);
addPart(upperBody, new THREE.ConeGeometry(0.07, 0.32, 6), enemyJointMat,  0.55, 2.10, 0);

// Neck
addPart(upperBody, new THREE.CylinderGeometry(0.10, 0.10, 0.12, 12), enemyJointMat, 0, 1.96, 0);

// Head (helmet) — slightly tilted forward for menace
const enemyHead = new THREE.Group();
enemyHead.position.set(0, 2.10, 0);
enemyHead.rotation.x = 0.05;
upperBody.add(enemyHead);

addPart(enemyHead, new THREE.BoxGeometry(0.42, 0.36, 0.42), enemyMetalMat, 0, 0, 0);
// Helmet crest (back fin)
addPart(enemyHead, new THREE.BoxGeometry(0.06, 0.36, 0.30), enemyArmorMat, 0, 0.05, -0.18);
// Brow plate
addPart(enemyHead, new THREE.BoxGeometry(0.44, 0.10, 0.06), enemyArmorDarkMat, 0, 0.10, 0.22);
// Visor — main glowing band
addPart(enemyHead, new THREE.BoxGeometry(0.36, 0.10, 0.04), enemyVisorMat, 0, 0.0, 0.215);
// Visor split (vertical)
addPart(enemyHead, new THREE.BoxGeometry(0.02, 0.12, 0.06), enemyArmorDarkMat, 0, 0.0, 0.225);
// Cheek plates / mandible
addPart(enemyHead, new THREE.BoxGeometry(0.06, 0.18, 0.18), enemyArmorMat, -0.20, -0.10, 0.13);
addPart(enemyHead, new THREE.BoxGeometry(0.06, 0.18, 0.18), enemyArmorMat,  0.20, -0.10, 0.13);
// Antenna with beacon
addPart(enemyHead, new THREE.CylinderGeometry(0.018, 0.018, 0.45, 8), enemyJointMat, -0.14, 0.42, -0.08);

// Beacon glow above enemy so the player can spot them
const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff5050, transparent: true, opacity: 0.85 });
const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.10, 12, 8), beaconMat);
beacon.position.set(-0.14, 0.66, -0.08);
enemyHead.add(beacon);

const enemyLight = new THREE.PointLight(0xff3030, 1.8, 6, 2);
enemyLight.position.set(0, 0.0, 0.22);
enemyHead.add(enemyLight);

// ---------- Arms ----------
function buildArm(side, holdsWeapon) {
    const arm = new THREE.Group();
    arm.position.set(0.55 * side, 1.78, 0);
    // Slight outward+downward angle for "ready" pose; right arm holds weapon higher
    arm.rotation.x = holdsWeapon ? -0.4 : -0.15;
    arm.rotation.z = side * 0.08;

    // Shoulder ball
    addPart(arm, new THREE.SphereGeometry(0.13, 12, 10), enemyJointMat, 0, 0, 0);
    // Upper arm
    addPart(arm, new THREE.CylinderGeometry(0.10, 0.09, 0.42, 12), enemyArmorMat, 0, -0.22, 0);
    // Elbow joint
    addPart(arm, new THREE.SphereGeometry(0.10, 12, 10), enemyJointMat, 0, -0.45, 0);

    // Forearm — nested group so we could bend the elbow if desired
    const forearm = new THREE.Group();
    forearm.position.set(0, -0.45, 0);
    forearm.rotation.x = holdsWeapon ? -0.55 : -0.25;
    arm.add(forearm);

    addPart(forearm, new THREE.CylinderGeometry(0.09, 0.10, 0.40, 12), enemyMetalMat, 0, -0.21, 0);
    // Forearm plate accent
    addPart(forearm, new THREE.BoxGeometry(0.06, 0.30, 0.16), enemyTrimMat, 0, -0.21, 0.10);
    // Hand / glove
    addPart(forearm, new THREE.BoxGeometry(0.16, 0.14, 0.20), enemyJointMat, 0, -0.46, 0.04);

    return { arm, forearm };
}

const leftArmAssembly = buildArm(-1, false);
const rightArmAssembly = buildArm(1, true);
upperBody.add(leftArmAssembly.arm);
upperBody.add(rightArmAssembly.arm);

// ---------- Weapon (held by right hand / forearm) ----------
const enemyWeapon = new THREE.Group();
// Anchored on the right forearm, oriented so the barrel points along +Z (forward)
enemyWeapon.position.set(-0.04, -0.46, 0.16);
enemyWeapon.rotation.x = 0.55;        // counter the forearm tilt so barrel ends up level
rightArmAssembly.forearm.add(enemyWeapon);

addPart(enemyWeapon, new THREE.BoxGeometry(0.12, 0.16, 0.55), enemyWeaponMat, 0, 0, 0.20);
addPart(enemyWeapon, new THREE.BoxGeometry(0.06, 0.12, 0.20), enemyWeaponMat, 0, -0.14, 0.10);
// Stock
addPart(enemyWeapon, new THREE.BoxGeometry(0.10, 0.12, 0.22), enemyWeaponMat, 0, 0.02, -0.18);
// Barrel
addPart(enemyWeapon, new THREE.CylinderGeometry(0.035, 0.035, 0.55, 12), enemyWeaponMat,
        0, 0.04, 0.66, { rx: Math.PI / 2 });
// Front sight
addPart(enemyWeapon, new THREE.BoxGeometry(0.04, 0.08, 0.05), enemyWeaponMat, 0, 0.10, 0.55);
// Glowing energy clip
addPart(enemyWeapon, new THREE.BoxGeometry(0.10, 0.18, 0.10), enemyWeaponAccentMat, 0, -0.18, 0.20);

// Muzzle tip (used for tracer origin) and flash
const enemyMuzzleTip = new THREE.Object3D();
enemyMuzzleTip.position.set(0, 0.04, 0.96);
enemyWeapon.add(enemyMuzzleTip);

const enemyMuzzleFlashMat = new THREE.MeshBasicMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0,
});
const enemyMuzzleFlash = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), enemyMuzzleFlashMat);
enemyMuzzleFlash.position.copy(enemyMuzzleTip.position);
enemyWeapon.add(enemyMuzzleFlash);

const enemyMuzzleLight = new THREE.PointLight(0xffd166, 0, 4, 2);
enemyMuzzleLight.position.copy(enemyMuzzleTip.position);
enemyWeapon.add(enemyMuzzleLight);

const enemy = {
    pos: new THREE.Vector3(ARENA_HALF - 4, 0, ARENA_HALF - 4),
    yaw: -Math.PI * 3 / 4,
    health: ENEMY_MAX_HEALTH,
    fireCooldown: 1.2,           // brief grace at start
    strafeDir: 1,
    strafeTimer: 0,
    state: 'engage',             // 'engage' | 'reposition'
    stateTimer: 0,
    target: new THREE.Vector3(),
    walkPhase: 0,                // drives leg swing
    walkAmount: 0,                // 0..1 smoothed "is walking"
    weaponKick: 0,                // 0..1 recoil offset for the weapon
    dead: false,
    burstShotsRemaining: ENEMY_BURST_MIN,
};

function placeEnemy() {
    enemyGroup.position.copy(enemy.pos);
    enemyGroup.rotation.y = enemy.yaw;
}
placeEnemy();

// Player weapon model (a simple stylized rifle attached to the camera)
const weaponGroup = new THREE.Group();
camera.add(weaponGroup);
scene.add(camera);

const weaponMat = new THREE.MeshStandardMaterial({
    color: 0x222831,
    roughness: 0.4,
    metalness: 0.7,
});
const weaponAccent = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x0aa3b3,
    emissiveIntensity: 0.6,
    roughness: 0.3,
    metalness: 0.5,
});

const weaponBody = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.65), weaponMat);
weaponBody.position.set(0.32, -0.32, -0.55);
weaponGroup.add(weaponBody);

const weaponBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.45, 12), weaponMat);
weaponBarrel.rotation.x = Math.PI / 2;
weaponBarrel.position.set(0.32, -0.30, -0.95);
weaponGroup.add(weaponBarrel);

const weaponSight = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.08), weaponAccent);
weaponSight.position.set(0.32, -0.20, -0.45);
weaponGroup.add(weaponSight);

const weaponGrip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.1), weaponMat);
weaponGrip.position.set(0.32, -0.45, -0.35);
weaponGroup.add(weaponGrip);

// Muzzle flash
const muzzleFlashMat = new THREE.MeshBasicMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0,
});
const muzzleFlash = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), muzzleFlashMat);
muzzleFlash.position.set(0.32, -0.30, -1.18);
weaponGroup.add(muzzleFlash);

const muzzleLight = new THREE.PointLight(0xffd166, 0, 4, 2);
muzzleLight.position.copy(muzzleFlash.position);
weaponGroup.add(muzzleLight);

// ============================================================
// Bullet tracers (visual only — actual hit detection is hitscan)
// ============================================================
const tracers = [];
const tracerMat = new THREE.LineBasicMaterial({
    color: 0xfff1a8,
    transparent: true,
    opacity: 1.0,
});
const enemyTracerMat = new THREE.LineBasicMaterial({
    color: 0xff8f6b,
    transparent: true,
    opacity: 1.0,
});

function spawnTracer(from, to, isEnemy) {
    const geom = new THREE.BufferGeometry().setFromPoints([from.clone(), to.clone()]);
    const mat = (isEnemy ? enemyTracerMat : tracerMat).clone();
    const line = new THREE.Line(geom, mat);
    scene.add(line);
    tracers.push({ line, life: 0.08 });
}

// Impact spark/decal
function spawnImpact(point, normal) {
    const sparkMat = new THREE.MeshBasicMaterial({
        color: 0xffdd88,
        transparent: true,
        opacity: 1.0,
    });
    const spark = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), sparkMat);
    spark.position.copy(point);
    if (normal) spark.position.add(normal.clone().multiplyScalar(0.02));
    scene.add(spark);
    tracers.push({ line: spark, life: 0.18, scaleOut: true });
}

// ============================================================
// Input
// ============================================================
const keys = new Set();
window.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Space'].includes(e.key) ||
        e.code === 'Space') {
        e.preventDefault();
    }
    keys.add(e.code);
    if (e.code === 'KeyR') tryReload();
});
window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
});

// ============================================================
// Helpers
// ============================================================
const tmpVec = new THREE.Vector3();
const tmpVec2 = new THREE.Vector3();
const raycaster = new THREE.Raycaster();
raycaster.far = MAX_RANGE;

// Slide collision: nudge a target sphere position out of any obstacle box.
function resolveCollision(pos, radius) {
    for (let i = 0; i < obstacles.length; i++) {
        const box = obstacles[i].box;
        // Closest point on box (XZ plane) to the sphere
        const cx = Math.max(box.min.x, Math.min(pos.x, box.max.x));
        const cz = Math.max(box.min.z, Math.min(pos.z, box.max.z));
        const dx = pos.x - cx;
        const dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 < radius * radius) {
            // Sphere center inside or overlapping; push out along the shortest axis
            if (d2 > 1e-6) {
                const d = Math.sqrt(d2);
                const push = (radius - d) + 0.001;
                pos.x += (dx / d) * push;
                pos.z += (dz / d) * push;
            } else {
                // Center exactly on box; pick the smallest of 4 axes to escape
                const left   = pos.x - box.min.x;
                const right  = box.max.x - pos.x;
                const back   = pos.z - box.min.z;
                const front  = box.max.z - pos.z;
                const m = Math.min(left, right, back, front);
                if (m === left)  pos.x = box.min.x - radius - 0.001;
                else if (m === right) pos.x = box.max.x + radius + 0.001;
                else if (m === back)  pos.z = box.min.z - radius - 0.001;
                else                  pos.z = box.max.z + radius + 0.001;
            }
        }
    }
    pos.x = Math.max(-ARENA_HALF + radius + 0.05, Math.min(ARENA_HALF - radius - 0.05, pos.x));
    pos.z = Math.max(-ARENA_HALF + radius + 0.05, Math.min(ARENA_HALF - radius - 0.05, pos.z));
}

// Raycast against arena meshes; returns nearest hit object/distance/point/normal
function castRay(origin, dir, maxDist = MAX_RANGE) {
    raycaster.set(origin, dir.clone().normalize());
    raycaster.far = maxDist;
    const hits = raycaster.intersectObjects(colliderMeshes, false);
    if (hits.length === 0) return null;
    return hits[0];
}

// Line-of-sight from src to tgt (for the AI). Treats walls/cover as blockers.
function hasLineOfSight(src, tgt) {
    const dir = tmpVec.copy(tgt).sub(src);
    const dist = dir.length();
    dir.normalize();
    raycaster.set(src, dir);
    raycaster.far = dist;
    const hits = raycaster.intersectObjects(colliderMeshes, false);
    return hits.length === 0;
}

// ============================================================
// Damage / hit feedback
// ============================================================
const hitMarkerEl = document.getElementById('hit-marker');
const damageEl = document.getElementById('damage-vignette');

let hitMarkerTimer = 0;
function flashHitMarker() {
    hitMarkerEl.classList.add('show');
    hitMarkerTimer = 0.16;
}

let damageVignetteTimer = 0;
function flashDamage() {
    damageEl.classList.add('show');
    damageVignetteTimer = 0.4;
}

// ============================================================
// Shooting
// ============================================================
let muzzleFlashTimer = 0;

function tryFire() {
    if (gameState !== 'playing') return;
    if (player.fireCooldown > 0) return;
    if (player.reloadT > 0) return;
    if (player.ammo <= 0) {
        tryReload();
        return;
    }

    player.ammo--;
    player.fireCooldown = PLAYER_FIRE_COOLDOWN;
    player.shotsFired++;

    // Origin is camera position, direction is camera forward
    const origin = camera.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);

    // Slightly offset start to weapon barrel to make tracer feel right
    const tracerStart = origin.clone().add(dir.clone().multiplyScalar(1.0))
        .add(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(0.3))
        .add(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(-0.25));

    // Test enemy hit first (sphere around enemy torso/head)
    const enemyCenter = enemy.pos.clone();
    enemyCenter.y = 1.2;
    const toEnemy = enemyCenter.clone().sub(origin);
    const along = toEnemy.dot(dir);
    let endPoint = origin.clone().add(dir.clone().multiplyScalar(MAX_RANGE));
    let hitEnemy = false;

    // Wall hit distance
    const wallHit = castRay(origin, dir, MAX_RANGE);
    let wallDist = wallHit ? wallHit.distance : MAX_RANGE;

    if (along > 0 && along < wallDist) {
        const closest = origin.clone().add(dir.clone().multiplyScalar(along));
        const perp = enemyCenter.distanceTo(closest);
        // Hit radius captures torso AND head
        if (perp < 0.7 && enemy.health > 0) {
            hitEnemy = true;
            endPoint = closest;
            damageEnemy(PLAYER_DAMAGE);
            player.hitsLanded++;
            flashHitMarker();
        }
    }

    if (!hitEnemy && wallHit) {
        endPoint = wallHit.point.clone();
        spawnImpact(endPoint, wallHit.face ? wallHit.face.normal : null);
    }

    spawnTracer(tracerStart, endPoint, false);

    // Muzzle flash
    muzzleFlash.material.opacity = 1.0;
    muzzleLight.intensity = 3.0;
    muzzleFlashTimer = 0.06;

    // Recoil kick
    weaponGroup.position.z = 0.06;
    camera.rotation.x += 0.012;

    updateHUD();

    if (player.ammo === 0) {
        tryReload();
    }
}

function tryReload() {
    if (gameState !== 'playing') return;
    if (player.reloadT > 0) return;
    if (player.ammo === MAGAZINE_SIZE) return;
    player.reloadT = RELOAD_TIME;
}

let enemyHitFlashTimer = 0;
function damageEnemy(amount) {
    enemy.health = Math.max(0, enemy.health - amount);
    enemyArmorMat.emissive.setHex(0xff8888);
    enemyArmorMat.emissiveIntensity = 1.2;
    enemyHitFlashTimer = 0.12;
    updateHUD();
    if (enemy.health <= 0) {
        enemy.dead = true;
        endGame(true);
    }
}

function damagePlayer(amount, fromPos) {
    player.health = Math.max(0, player.health - amount);
    flashDamage();
    if (fromPos) {
        const dx = fromPos.x - player.pos.x;
        const dz = fromPos.z - player.pos.z;
        player.damageFromDir = Math.atan2(dx, dz);
        player.damageIndicatorTimer = 1.4;
    }
    updateHUD();
    if (player.health <= 0) endGame(false);
}

// ============================================================
// AI logic
// ============================================================
let aiThinkTimer = 0;

function pickRepositionTarget() {
    // Pick a random reachable point that has line-of-sight blocked from player
    // (so the enemy can rotate around cover) but is not inside a wall.
    for (let i = 0; i < 40; i++) {
        const x = (Math.random() * 2 - 1) * (ARENA_HALF - 3);
        const z = (Math.random() * 2 - 1) * (ARENA_HALF - 3);
        const candidate = new THREE.Vector3(x, 0, z);
        if (candidate.distanceTo(player.pos) < 6) continue;
        // Skip if it's inside an obstacle
        let inside = false;
        for (let j = 0; j < obstacles.length; j++) {
            const b = obstacles[j].box;
            if (x > b.min.x - ENEMY_RADIUS && x < b.max.x + ENEMY_RADIUS &&
                z > b.min.z - ENEMY_RADIUS && z < b.max.z + ENEMY_RADIUS) {
                inside = true; break;
            }
        }
        if (!inside) return candidate;
    }
    return new THREE.Vector3(0, 0, 0);
}

const ENEMY_WEAPON_REST_Z = 0.16;

function updateEnemyAnimation(dt, moved) {
    // Smooth a "walking" amount for blending leg motion
    const targetWalking = moved > 0.005 ? 1 : 0;
    enemy.walkAmount += (targetWalking - enemy.walkAmount) * Math.min(1, dt * 10);

    // Phase advances proportionally to distance moved (so visual leg speed
    // tracks actual movement speed). When idle, it slowly winds down.
    enemy.walkPhase += moved * 8;

    const swing = Math.sin(enemy.walkPhase) * 0.65 * enemy.walkAmount;
    enemyLeftLeg.rotation.x = swing;
    enemyRightLeg.rotation.x = -swing;
    // Slight counter-twist of the upper body
    upperBody.rotation.y = Math.sin(enemy.walkPhase) * 0.06 * enemy.walkAmount;

    // Idle breathing sway (only when not really walking)
    const t = performance.now() / 1000;
    enemyRoot.rotation.z = Math.sin(t * 1.4) * 0.015 * (1 - enemy.walkAmount);
    // Subtle vertical bob during locomotion
    enemyRoot.position.y = Math.abs(Math.sin(enemy.walkPhase)) * 0.04 * enemy.walkAmount;

    // Weapon recoil decay (pulls back, returns smoothly)
    enemy.weaponKick = Math.max(0, enemy.weaponKick - dt * 6);
    enemyWeapon.position.z = ENEMY_WEAPON_REST_Z - enemy.weaponKick * 0.08;

    // Muzzle flash fade
    if (enemyMuzzleFlash.material.opacity > 0) {
        enemyMuzzleFlash.material.opacity = Math.max(0, enemyMuzzleFlash.material.opacity - dt * 16);
        enemyMuzzleLight.intensity = Math.max(0, enemyMuzzleLight.intensity - dt * 40);
    }

    // Death tilt — fall forward over ~0.5s
    if (enemy.dead) {
        const targetTilt = 1.4;
        enemyRoot.rotation.x += (targetTilt - enemyRoot.rotation.x) * Math.min(1, dt * 5);
        enemyVisorMat.emissiveIntensity = Math.max(0, enemyVisorMat.emissiveIntensity - dt * 4);
        beaconMat.opacity = Math.max(0, beaconMat.opacity - dt * 4);
        enemyLight.intensity = Math.max(0, enemyLight.intensity - dt * 4);
    }
}

function updateEnemy(dt) {
    const prevPos = enemy.pos.clone();

    if (enemy.dead || gameState !== 'playing') {
        if (enemy.dead) updateEnemyAnimation(dt, 0);
        return;
    }

    const playerPos = player.pos.clone();
    const eyeFromEnemy = enemy.pos.clone(); eyeFromEnemy.y = 1.5;
    const eyeFromPlayer = player.pos.clone();
    const sees = hasLineOfSight(eyeFromEnemy, eyeFromPlayer);
    enemy.sees = sees;
    if (sees && !enemy.prevSees) {
        showNotification('CONTACT — ENEMY SPOTTED', 1200, 'warn');
    }
    enemy.prevSees = sees;

    // Always face the player when in line of sight; otherwise rotate toward target
    const desiredYawTarget = sees
        ? Math.atan2(playerPos.x - enemy.pos.x, playerPos.z - enemy.pos.z)
        : Math.atan2(enemy.target.x - enemy.pos.x, enemy.target.z - enemy.pos.z);

    // Smoothly turn
    let dy = desiredYawTarget - enemy.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    enemy.yaw += Math.max(-3.0 * dt, Math.min(3.0 * dt, dy));

    // State: pick what to do
    enemy.stateTimer -= dt;
    enemy.fireCooldown -= dt;

    const distToPlayer = enemy.pos.distanceTo(playerPos);

    if (sees) {
        // Engage: maintain medium range, strafe, shoot
        enemy.state = 'engage';
        enemy.stateTimer = 1.0;

        // Strafe direction flip
        enemy.strafeTimer -= dt;
        if (enemy.strafeTimer <= 0) {
            enemy.strafeDir = Math.random() < 0.5 ? 1 : -1;
            enemy.strafeTimer = 0.7 + Math.random() * 0.9;
        }

        // Move: try to keep ~10 units away and strafe perpendicular
        const dirToPlayer = playerPos.clone().sub(enemy.pos);
        dirToPlayer.y = 0;
        dirToPlayer.normalize();
        const strafe = new THREE.Vector3(-dirToPlayer.z, 0, dirToPlayer.x).multiplyScalar(enemy.strafeDir);

        let move = new THREE.Vector3();
        if (distToPlayer > 14) move.add(dirToPlayer);
        else if (distToPlayer < 7) move.sub(dirToPlayer);
        move.add(strafe.multiplyScalar(0.85));
        if (move.lengthSq() > 0) {
            move.normalize().multiplyScalar(ENEMY_MOVE_SPEED * dt);
            const newPos = enemy.pos.clone().add(move);
            // Slide along x then z for natural collision
            const tryX = enemy.pos.clone(); tryX.x = newPos.x;
            resolveCollision(tryX, ENEMY_RADIUS);
            const tryZ = tryX.clone(); tryZ.z = newPos.z;
            resolveCollision(tryZ, ENEMY_RADIUS);
            enemy.pos.copy(tryZ);
        }

        // Shoot when roughly facing the player — burst-fire pattern
        const angleToPlayer = Math.abs(((desiredYawTarget - enemy.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (enemy.fireCooldown <= 0 && angleToPlayer < 0.28) {
            enemyFire();
            enemy.burstShotsRemaining--;
            if (enemy.burstShotsRemaining <= 0) {
                enemy.burstShotsRemaining = ENEMY_BURST_MIN +
                    Math.floor(Math.random() * (ENEMY_BURST_MAX - ENEMY_BURST_MIN + 1));
                enemy.fireCooldown = ENEMY_FIRE_COOLDOWN_PAUSE + Math.random() * 0.35;
            } else {
                enemy.fireCooldown = ENEMY_FIRE_COOLDOWN_BURST + Math.random() * 0.04;
            }
        }
    } else {
        // Reposition toward a target where it can probably find the player
        if (enemy.state !== 'reposition' || enemy.stateTimer <= 0 || enemy.pos.distanceTo(enemy.target) < 1.5) {
            enemy.state = 'reposition';
            enemy.target.copy(pickRepositionTarget());
            enemy.stateTimer = 3.5;
        }
        const dirToTarget = enemy.target.clone().sub(enemy.pos);
        dirToTarget.y = 0;
        if (dirToTarget.lengthSq() > 0.04) {
            dirToTarget.normalize().multiplyScalar(ENEMY_MOVE_SPEED * dt);
            const newPos = enemy.pos.clone().add(dirToTarget);
            const tryX = enemy.pos.clone(); tryX.x = newPos.x;
            resolveCollision(tryX, ENEMY_RADIUS);
            const tryZ = tryX.clone(); tryZ.z = newPos.z;
            resolveCollision(tryZ, ENEMY_RADIUS);
            enemy.pos.copy(tryZ);
        }
    }

    placeEnemy();

    const moved = enemy.pos.distanceTo(prevPos);
    updateEnemyAnimation(dt, moved);
}

function enemyFire() {
    if (enemy.dead) return;

    // Origin: enemy weapon muzzle tip in world space
    const origin = new THREE.Vector3();
    enemyMuzzleTip.getWorldPosition(origin);

    const target = player.pos.clone();
    target.y = PLAYER_EYE_HEIGHT - 0.2;
    // Lead the target by predicting where the player will be after ENEMY_LEAD_TIME
    target.add(player.vel.clone().multiplyScalar(ENEMY_LEAD_TIME));
    let dir = target.clone().sub(origin).normalize();

    // Add small inaccuracy
    const yawErr = (Math.random() * 2 - 1) * ENEMY_AIM_INACCURACY;
    const pitchErr = (Math.random() * 2 - 1) * ENEMY_AIM_INACCURACY;
    const right = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const up = new THREE.Vector3(0, 1, 0);
    dir.add(right.multiplyScalar(yawErr));
    dir.add(up.multiplyScalar(pitchErr));
    dir.normalize();

    const wallHit = castRay(origin, dir, MAX_RANGE);
    const wallDist = wallHit ? wallHit.distance : MAX_RANGE;

    // Test player hit (sphere)
    const playerCenter = player.pos.clone();
    const toPlayer = playerCenter.clone().sub(origin);
    const along = toPlayer.dot(dir);
    let endPoint = origin.clone().add(dir.clone().multiplyScalar(MAX_RANGE));
    let hit = false;

    if (along > 0 && along < wallDist) {
        const closest = origin.clone().add(dir.clone().multiplyScalar(along));
        const perp = playerCenter.distanceTo(closest);
        if (perp < PLAYER_RADIUS + 0.25) {
            hit = true;
            endPoint = closest;
            damagePlayer(ENEMY_DAMAGE, origin);
        }
    }

    if (!hit && wallHit) {
        endPoint = wallHit.point.clone();
        spawnImpact(endPoint, wallHit.face ? wallHit.face.normal : null);
    }

    spawnTracer(origin, endPoint, true);

    // Muzzle flash + recoil kick
    enemyMuzzleFlash.material.opacity = 1.0;
    enemyMuzzleLight.intensity = 2.5;
    enemy.weaponKick = 1.0;
}

// ============================================================
// HUD
// ============================================================
const playerHealthFill = document.getElementById('player-health-fill');
const playerHealthText = document.getElementById('player-health-text');
const enemyHealthFill = document.getElementById('enemy-health-fill');
const enemyHealthText = document.getElementById('enemy-health-text');
const ammoCount = document.getElementById('ammo-count');
const ammoMax = document.getElementById('ammo-max');
const reloadProgressEl = document.getElementById('reload-progress');
const reloadFillEl = document.getElementById('reload-fill');
const matchTimerEl = document.getElementById('match-timer');
const notificationEl = document.getElementById('notification');
const damageDirectionEl = document.getElementById('damage-direction');
const losDotEl = document.querySelector('.los-dot');
const losTextEl = document.getElementById('los-text');

// ---- Minimap (Canvas2D) ----
const minimapCanvas = document.getElementById('minimap');
const minimapCtx = minimapCanvas.getContext('2d');
const MINIMAP_SIZE = minimapCanvas.width;
const MINIMAP_RADIUS_WORLD = 24;          // half world-units shown on the radar
const MINIMAP_PX_PER_UNIT = (MINIMAP_SIZE * 0.5) / MINIMAP_RADIUS_WORLD;

// Pre-compute obstacle outlines (XZ rect for each non-wall cover) once, since
// we don't add cover at runtime.
const minimapObstacles = obstacles.map((o) => {
    const b = o.box;
    return {
        x: (b.min.x + b.max.x) / 2,
        z: (b.min.z + b.max.z) / 2,
        w: b.max.x - b.min.x,
        d: b.max.z - b.min.z,
    };
});

function drawMinimap() {
    const ctx = minimapCtx;
    const cx = MINIMAP_SIZE / 2;
    const cy = MINIMAP_SIZE / 2;

    ctx.clearRect(0, 0, MINIMAP_SIZE, MINIMAP_SIZE);

    // Background grid
    ctx.fillStyle = 'rgba(8, 14, 26, 0.95)';
    ctx.fillRect(0, 0, MINIMAP_SIZE, MINIMAP_SIZE);

    ctx.save();
    ctx.translate(cx, cy);
    // World rotates so the player always faces "up" (north)
    ctx.rotate(player.yaw);

    // Faint range rings
    ctx.strokeStyle = 'rgba(120, 200, 255, 0.18)';
    ctx.lineWidth = 1;
    for (const r of [8, 16, 24]) {
        ctx.beginPath();
        ctx.arc(0, 0, r * MINIMAP_PX_PER_UNIT, 0, Math.PI * 2);
        ctx.stroke();
    }

    // Sweep-style radial guides
    ctx.beginPath();
    ctx.moveTo(-MINIMAP_SIZE, 0);
    ctx.lineTo(MINIMAP_SIZE, 0);
    ctx.moveTo(0, -MINIMAP_SIZE);
    ctx.lineTo(0, MINIMAP_SIZE);
    ctx.stroke();

    // Translate so player position is at center.
    // World point (x, z) maps to map space (x - player.x, z - player.z), then
    // we draw with -dz on the y-axis so +Z (forward) is up.
    const px = player.pos.x;
    const pz = player.pos.z;
    const sx = (wx) => (wx - px) * MINIMAP_PX_PER_UNIT;
    const sy = (wz) => -(wz - pz) * MINIMAP_PX_PER_UNIT;

    // Arena outline
    ctx.strokeStyle = 'rgba(120, 200, 255, 0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.rect(
        sx(-ARENA_HALF),
        sy(ARENA_HALF),
        ARENA_HALF * 2 * MINIMAP_PX_PER_UNIT,
        ARENA_HALF * 2 * MINIMAP_PX_PER_UNIT,
    );
    ctx.stroke();

    // Cover obstacles
    ctx.fillStyle = 'rgba(140, 165, 200, 0.45)';
    ctx.strokeStyle = 'rgba(180, 210, 255, 0.7)';
    ctx.lineWidth = 1;
    for (let i = 0; i < minimapObstacles.length; i++) {
        const o = minimapObstacles[i];
        const x = sx(o.x);
        const y = sy(o.z);
        const w = o.w * MINIMAP_PX_PER_UNIT;
        const h = o.d * MINIMAP_PX_PER_UNIT;
        ctx.fillRect(x - w / 2, y - h / 2, w, h);
        ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    }

    // Enemy blip (only when alive)
    if (enemy.health > 0) {
        const ex = sx(enemy.pos.x);
        const ey = sy(enemy.pos.z);
        // Clamp to inside the radar disc
        const dist = Math.hypot(ex, ey);
        const maxR = MINIMAP_SIZE / 2 - 6;
        let bx = ex, by = ey, offRadar = false;
        if (dist > maxR) {
            const k = maxR / dist;
            bx = ex * k; by = ey * k;
            offRadar = true;
        }
        const visible = enemy.sees; // when we see them, they see us
        const baseColor = visible ? 'rgba(255, 70, 70, 1)' : 'rgba(245, 158, 11, 1)';
        const haloColor = visible ? 'rgba(255, 70, 70, 0.35)' : 'rgba(245, 158, 11, 0.25)';

        // Halo
        ctx.fillStyle = haloColor;
        ctx.beginPath();
        ctx.arc(bx, by, 11, 0, Math.PI * 2);
        ctx.fill();

        // Blip
        ctx.fillStyle = baseColor;
        ctx.beginPath();
        ctx.arc(bx, by, offRadar ? 4 : 5.5, 0, Math.PI * 2);
        ctx.fill();

        // Tick mark indicating enemy's facing direction (small line from blip)
        const efx = Math.sin(enemy.yaw) * 9;
        const efz = -Math.cos(enemy.yaw) * 9;
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + efx, by + efz);
        ctx.stroke();

        if (offRadar) {
            // Outer ring to show this is clamped to the radar edge
            ctx.strokeStyle = baseColor;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(bx, by, 7, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    ctx.restore();

    // Player marker at center (a bright triangle pointing UP, which is the
    // player's forward — because we rotated the world by player.yaw above).
    ctx.fillStyle = 'rgba(120, 255, 180, 1)';
    ctx.strokeStyle = 'rgba(20, 30, 30, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 9);
    ctx.lineTo(cx - 6, cy + 6);
    ctx.lineTo(cx + 6, cy + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Label "N" up top to indicate player-forward
    ctx.fillStyle = 'rgba(120, 255, 180, 0.6)';
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('FWD', cx, 12);
}

function updateLOSStatus() {
    if (!losDotEl) return;
    if (enemy.health <= 0) {
        losDotEl.classList.remove('los-yes');
        losDotEl.classList.add('los-no');
        losTextEl.textContent = 'CLEAR';
        return;
    }
    if (enemy.sees) {
        losDotEl.classList.add('los-yes');
        losDotEl.classList.remove('los-no');
        losTextEl.textContent = 'CONTACT';
    } else {
        losDotEl.classList.remove('los-yes');
        losDotEl.classList.add('los-no');
        losTextEl.textContent = 'TRACKING';
    }
}

// ---- Notifications ----
let notificationTimer = 0;
function showNotification(text, duration = 1200, kind = '') {
    notificationEl.textContent = text;
    notificationEl.className = '';
    if (kind) notificationEl.classList.add(kind);
    notificationEl.classList.add('show');
    notificationTimer = duration / 1000;
}

function updateHUD() {
    const ph = (player.health / PLAYER_MAX_HEALTH) * 100;
    playerHealthFill.style.width = ph + '%';
    playerHealthText.textContent = Math.ceil(player.health);

    const eh = (enemy.health / ENEMY_MAX_HEALTH) * 100;
    enemyHealthFill.style.width = eh + '%';
    enemyHealthText.textContent = Math.ceil(enemy.health);

    if (player.reloadT > 0) {
        ammoCount.textContent = '— —';
        ammoCount.classList.remove('empty');
    } else {
        ammoCount.textContent = player.ammo;
        ammoCount.classList.toggle('empty', player.ammo === 0);
    }
    ammoMax.textContent = MAGAZINE_SIZE;
}

// ============================================================
// Game state / start / end
// ============================================================
let gameState = 'menu';      // 'menu' | 'playing' | 'ended'
let startTime = 0;

const startScreen = document.getElementById('start-screen');
const endScreen = document.getElementById('end-screen');
const endTitle = document.getElementById('end-title');
const endSubtitle = document.getElementById('end-subtitle');
const startBtn = document.getElementById('start-btn');
const restartBtn = document.getElementById('restart-btn');

function startGame() {
    gameState = 'playing';
    startTime = performance.now();

    // Reset state
    player.pos.set(-ARENA_HALF + 4, PLAYER_EYE_HEIGHT, -ARENA_HALF + 4);
    player.prevPos.copy(player.pos);
    player.vel.set(0, 0, 0);
    player.yaw = Math.PI / 4;
    player.pitch = 0;
    player.health = PLAYER_MAX_HEALTH;
    player.ammo = MAGAZINE_SIZE;
    player.reloadT = 0;
    player.fireCooldown = 0;
    player.shotsFired = 0;
    player.hitsLanded = 0;
    player.damageIndicatorTimer = 0;
    damageDirectionEl.classList.remove('show');
    reloadProgressEl.classList.remove('show');
    reloadFillEl.style.width = '0%';
    notificationEl.classList.remove('show');
    notificationTimer = 0;

    enemy.pos.set(ARENA_HALF - 4, 0, ARENA_HALF - 4);
    enemy.yaw = -Math.PI * 3 / 4;
    enemy.health = ENEMY_MAX_HEALTH;
    enemy.fireCooldown = 1.2;
    enemy.state = 'engage';
    enemy.stateTimer = 0;
    enemy.walkPhase = 0;
    enemy.walkAmount = 0;
    enemy.weaponKick = 0;
    enemy.dead = false;
    enemy.burstShotsRemaining = ENEMY_BURST_MIN;
    enemy.sees = false;
    enemy.prevSees = false;
    enemyRoot.rotation.set(0, 0, 0);
    enemyRoot.position.set(0, 0, 0);
    enemyArmorMat.emissive.setHex(0x330404);
    enemyArmorMat.emissiveIntensity = 0.5;
    enemyVisorMat.emissiveIntensity = 2.4;
    beaconMat.opacity = 0.85;
    placeEnemy();

    startScreen.classList.add('hidden');
    endScreen.classList.add('hidden');
    updateHUD();
}

function endGame(victory) {
    if (gameState === 'ended') return;
    gameState = 'ended';
    keys.clear();

    endTitle.textContent = victory ? 'VICTORY' : 'DEFEAT';
    endTitle.classList.toggle('defeat', !victory);
    endSubtitle.textContent = victory
        ? 'You eliminated your opponent.'
        : 'You were eliminated.';

    const elapsed = (performance.now() - startTime) / 1000;
    document.getElementById('stat-time').textContent = elapsed.toFixed(1) + 's';
    document.getElementById('stat-shots').textContent = player.shotsFired;
    document.getElementById('stat-hits').textContent = player.hitsLanded;
    const acc = player.shotsFired === 0 ? 0 : Math.round(100 * player.hitsLanded / player.shotsFired);
    document.getElementById('stat-accuracy').textContent = acc + '%';

    setTimeout(() => endScreen.classList.remove('hidden'), 600);
}

startBtn.addEventListener('click', startGame);
restartBtn.addEventListener('click', startGame);

// ============================================================
// Main loop
// ============================================================
let lastT = performance.now();
let weaponBob = 0;

function update(dt) {
    if (gameState !== 'playing') return;

    // Player input
    let moveX = 0, moveZ = 0;
    if (keys.has('ArrowUp'))    moveZ -= 1;
    if (keys.has('ArrowDown'))  moveZ += 1;
    if (keys.has('ArrowLeft'))  player.yaw += PLAYER_TURN_SPEED * dt;
    if (keys.has('ArrowRight')) player.yaw -= PLAYER_TURN_SPEED * dt;

    // Convert local move (z is forward in player's facing) into world space
    if (moveX !== 0 || moveZ !== 0) {
        const len = Math.hypot(moveX, moveZ);
        moveX /= len; moveZ /= len;
        const cos = Math.cos(player.yaw);
        const sin = Math.sin(player.yaw);
        const worldX = moveX * cos + moveZ * sin;
        const worldZ = -moveX * sin + moveZ * cos;
        const speed = PLAYER_MOVE_SPEED;
        const dx = worldX * speed * dt;
        const dz = worldZ * speed * dt;

        const tryX = player.pos.clone(); tryX.x += dx;
        resolveCollision(tryX, PLAYER_RADIUS);
        const tryZ = tryX.clone(); tryZ.z += dz;
        resolveCollision(tryZ, PLAYER_RADIUS);
        player.pos.copy(tryZ);

        weaponBob += dt * 8;
    } else {
        weaponBob += dt * 2;
    }

    // Apply head/camera transform
    camera.position.copy(player.pos);
    camera.rotation.y = player.yaw;
    // Slight pitch decay (recoil settles back down)
    camera.rotation.x *= Math.max(0, 1 - dt * 6);

    // Weapon bob
    weaponGroup.position.x = Math.sin(weaponBob) * 0.012;
    weaponGroup.position.y = Math.abs(Math.sin(weaponBob * 1.0)) * 0.012;
    weaponGroup.position.z += (0 - weaponGroup.position.z) * Math.min(1, dt * 14);

    // Cooldowns
    player.fireCooldown = Math.max(0, player.fireCooldown - dt);
    if (player.reloadT > 0) {
        player.reloadT -= dt;
        reloadProgressEl.classList.add('show');
        const progress = 1 - (player.reloadT / RELOAD_TIME);
        reloadFillEl.style.width = (progress * 100).toFixed(1) + '%';
        if (player.reloadT <= 0) {
            player.reloadT = 0;
            player.ammo = MAGAZINE_SIZE;
            reloadProgressEl.classList.remove('show');
            reloadFillEl.style.width = '0%';
            updateHUD();
        }
    } else {
        reloadProgressEl.classList.remove('show');
    }

    if (keys.has('Space')) tryFire();

    // Muzzle flash decay
    if (muzzleFlashTimer > 0) {
        muzzleFlashTimer -= dt;
        const k = Math.max(0, muzzleFlashTimer / 0.06);
        muzzleFlash.material.opacity = k;
        muzzleLight.intensity = 3.0 * k;
    } else {
        muzzleFlash.material.opacity = 0;
        muzzleLight.intensity = 0;
    }

    // Hit marker fade
    if (hitMarkerTimer > 0) {
        hitMarkerTimer -= dt;
        if (hitMarkerTimer <= 0) hitMarkerEl.classList.remove('show');
    }
    if (damageVignetteTimer > 0) {
        damageVignetteTimer -= dt;
        if (damageVignetteTimer <= 0) damageEl.classList.remove('show');
    }

    // Damage direction indicator: rotate so the arrow points toward the
    // attacker relative to the player's current facing.
    if (player.damageIndicatorTimer > 0) {
        player.damageIndicatorTimer -= dt;
        // Convert world yaw of attacker into player-relative angle (degrees).
        // CSS rotation: 0deg means up. Our convention: yaw=0 means facing +Z.
        const rel = player.damageFromDir - player.yaw;
        damageDirectionEl.style.transform =
            `translate(-50%, -50%) rotate(${(rel * 180 / Math.PI).toFixed(2)}deg)`;
        damageDirectionEl.style.opacity = Math.min(1, player.damageIndicatorTimer / 0.3).toFixed(2);
        damageDirectionEl.classList.add('show');
        if (player.damageIndicatorTimer <= 0) {
            damageDirectionEl.classList.remove('show');
            damageDirectionEl.style.opacity = '';
        }
    }

    // Notification fadeout
    if (notificationTimer > 0) {
        notificationTimer -= dt;
        if (notificationTimer <= 0) {
            notificationEl.classList.remove('show');
        }
    }

    // Match timer
    if (gameState === 'playing') {
        const elapsed = (performance.now() - startTime) / 1000;
        const m = Math.floor(elapsed / 60);
        const s = Math.floor(elapsed % 60);
        matchTimerEl.textContent =
            String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }

    // Player velocity (for AI lead aim) — instantaneous from this frame's delta
    const vx = (player.pos.x - player.prevPos.x) / Math.max(dt, 1e-4);
    const vz = (player.pos.z - player.prevPos.z) / Math.max(dt, 1e-4);
    // Smooth a bit so single-frame spikes don't throw off prediction
    player.vel.x += (vx - player.vel.x) * Math.min(1, dt * 12);
    player.vel.z += (vz - player.vel.z) * Math.min(1, dt * 12);
    player.prevPos.copy(player.pos);

    // Minimap + LOS status
    drawMinimap();
    updateLOSStatus();

    // Tracers fade
    for (let i = tracers.length - 1; i >= 0; i--) {
        const t = tracers[i];
        t.life -= dt;
        if (t.life <= 0) {
            scene.remove(t.line);
            t.line.geometry?.dispose?.();
            t.line.material?.dispose?.();
            tracers.splice(i, 1);
        } else if (t.line.material) {
            t.line.material.opacity = Math.max(0, Math.min(1, t.life / 0.15));
            if (t.scaleOut) t.line.scale.setScalar(1 + (1 - t.life / 0.18) * 0.6);
        }
    }

    // Beacon pulse on the enemy
    const pulse = 0.7 + 0.3 * Math.sin(performance.now() / 220);
    beaconMat.opacity = pulse;
    enemyLight.intensity = 1.2 + pulse;

    // Enemy hit flash decay
    if (enemyHitFlashTimer > 0) {
        enemyHitFlashTimer -= dt;
        if (enemyHitFlashTimer <= 0) {
            enemyBodyMat.emissive.setHex(0x330404);
            enemyBodyMat.emissiveIntensity = 0.5;
        }
    }

    // AI
    updateEnemy(dt);
}

function loop() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;

    update(dt);

    renderer.render(scene, camera);
    requestAnimationFrame(loop);
}

updateHUD();
loop();
