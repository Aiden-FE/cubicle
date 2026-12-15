/**
 * Jointed employee scene model. The sculpt lives in each joint's local space,
 * so the same body works at the desk and on the aisle route.
 *
 * Measurements are metres. The chair seat is at 0.58, the desk surface at
 * 0.775, and the desk-facing direction is -z.
 *
 * @typedef {import("./employeeLook.js").EmployeeLook} EmployeeLook
 * @typedef {"sit" | "walk" | "stand"} RigMode
 * @typedef {{ x: number, z: number }} RigPosition
 */

import * as THREE from "three";
import { costumeFor, sculptArm, sculptHead, sculptHips, sculptLeg, sculptTorso } from "./avatarSculpt.js";

/** Joint dimensions shared by the rig and poses. */
export const RIG = {
  seatedHipY: 0.6,
  standingHipY: 1.02,
  thigh: 0.38,
  shin: 0.56,
  shoulderY: 0.53,
  headY: 0.72,
  upperArm: 0.32,
  forearm: 0.3,
};

/** @param {string | number} color @param {number} roughness */
function mat(color, roughness) {
  return new THREE.MeshStandardMaterial({ color, roughness });
}

/**
 * Build one employee. The caller positions the group and picks the pose each frame.
 * @param {EmployeeLook} look
 */
export function buildAvatarRig(look) {
  const group = new THREE.Group();
  group.name = `Employee_${look.id}`;

  const outfit = costumeFor(look);
  const hips = sculptHips(group, look, outfit);
  const shoulderY = RIG.shoulderY * look.height;
  const torsoPivot = new THREE.Group();
  torsoPivot.position.y = 0.092;
  group.add(torsoPivot);
  sculptTorso(torsoPivot, look, outfit, shoulderY);

  const headPivot = new THREE.Group();
  headPivot.position.set(0, shoulderY + 0.044, -0.005);
  torsoPivot.add(headPivot);
  sculptHead(headPivot, look, outfit);

  /** @param {number} side */
  function buildArm(side) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * outfit.shoulderWidth * 0.88, shoulderY - 0.061, -0.004);
    torsoPivot.add(shoulder);

    const elbow = new THREE.Group();
    elbow.position.y = -RIG.upperArm;
    shoulder.add(elbow);

    const hand = sculptArm(shoulder, elbow, look, outfit, side, RIG.upperArm, RIG.forearm);
    return { shoulder, elbow, hand };
  }

  const armL = buildArm(-1);
  const armR = buildArm(1);

  /** @param {number} side */
  function buildLeg(side) {
    const hip = new THREE.Group();
    hip.position.set(side * 0.088 * outfit.legWidth, -0.026, -0.006);
    group.add(hip);

    const knee = new THREE.Group();
    knee.position.y = -RIG.thigh;
    hip.add(knee);

    const foot = sculptLeg(hip, knee, look, outfit, side, RIG.thigh, RIG.shin);
    return { hip, knee, foot };
  }

  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  const phone = new THREE.Mesh(
    new THREE.BoxGeometry(0.075, 0.145, 0.012),
    mat(0x283333, 0.43),
  );
  const display = new THREE.Mesh(
    new THREE.PlaneGeometry(0.063, 0.128),
    new THREE.MeshStandardMaterial({ color: 0x3b6368, emissive: 0x89c5c3, emissiveIntensity: 0.35, roughness: 0.26 }),
  );
  display.position.z = 0.0065;
  phone.add(display);
  phone.visible = false;
  armR.elbow.add(phone);

  const cup = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.034, 0.095, 18),
    mat(0xeee2cc, 0.5),
  );
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.035, 18), mat(0x70462e, 0.4));
  coffee.rotation.x = -Math.PI / 2;
  coffee.position.y = 0.048;
  cup.add(coffee);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.021, 0.005, 6, 14), mat(0xeee2cc, 0.5));
  handle.position.set(0.037, -0.002, 0);
  cup.add(handle);
  cup.visible = false;
  armR.elbow.add(cup);

  const bottle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.036, 0.037, 0.153, 16),
    new THREE.MeshStandardMaterial({ color: 0x76b2ac, roughness: 0.29, transparent: true, opacity: 0.86 }),
  );
  const bottleCap = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.031, 0.028, 14), mat(0xe8dbbc, 0.5));
  bottleCap.position.y = 0.085;
  bottle.add(bottleCap);
  bottle.visible = false;
  armR.elbow.add(bottle);

  return {
    group,
    look,
    joints: { hips, torsoPivot, headPivot, armL, armR, legL, legR },
    props: { phone, cup, bottle },
  };
}

/** @param {number} now @param {number} period @param {number} amplitude */
function breathe(now, period, amplitude) {
  return Math.sin(now / period) * amplitude;
}

// Capture the actual wrist orientation, including torso pitch, shoulder roll
// and aisle heading. The shared scratch objects avoid allocations per pose.
const wristRotation = new THREE.Quaternion();
const heldRotation = new THREE.Quaternion();
const heldEuler = new THREE.Euler(0, 0, 0, "YXZ");
const reachBasis = new THREE.Matrix4();
const torsoInverse = new THREE.Quaternion();
const reach = new THREE.Vector3();
const bend = new THREE.Vector3();
const upper = new THREE.Vector3();
const lower = new THREE.Vector3();
const hinge = new THREE.Vector3();
const axisZ = new THREE.Vector3();

/**
 * Aim the two arm segments at a target in the seat's coordinate system. The
 * bend vector keeps the elbow down and to the side as the shoulder height
 * changes across appearances.
 * @param {ReturnType<typeof buildAvatarRig>["joints"]["armL"]} arm
 * @param {THREE.Group} torso @param {number} side
 * @param {number} x @param {number} y @param {number} z
 */
function reachFromSeat(arm, torso, side, x, y, z) {
  const { shoulder, elbow } = arm;
  const foreLength = RIG.forearm + 0.013;
  torsoInverse.copy(torso.quaternion).invert();
  reach.set(x, y - RIG.seatedHipY, z).sub(torso.position).applyQuaternion(torsoInverse).sub(shoulder.position);
  const distance = Math.min(reach.length(), RIG.upperArm + foreLength - 0.001);
  reach.normalize();
  bend.set(side * 0.39, -1, 0.24).addScaledVector(reach, -(side * 0.39 * reach.x - reach.y + 0.24 * reach.z)).normalize();
  const along = (RIG.upperArm ** 2 - foreLength ** 2 + distance ** 2) / (2 * distance);
  const across = Math.sqrt(Math.max(0, RIG.upperArm ** 2 - along ** 2));
  upper.copy(reach).multiplyScalar(along).addScaledVector(bend, across);
  lower.copy(reach).multiplyScalar(distance).sub(upper).normalize();
  upper.normalize();
  hinge.crossVectors(upper, lower).normalize();
  const flex = Math.acos(THREE.MathUtils.clamp(upper.dot(lower), -1, 1));
  upper.negate(); // the segment points down its local Y axis
  axisZ.crossVectors(hinge, upper);
  shoulder.quaternion.setFromRotationMatrix(reachBasis.makeBasis(hinge, upper, axisZ));
  elbow.rotation.set(flex, 0, 0);
}

/**
 * Pose the rig for one instant, then attach the active prop to its posed wrist.
 * @param {ReturnType<typeof buildAvatarRig>} rig
 * @param {{
 *   mode: RigMode,
 *   posture: string,
 *   walking: boolean,
 *   carrying: "coffee" | "water" | null,
 *   now: number,
 * }} input
 */
export function poseRig(rig, { mode, posture, walking, carrying, now }) {
  const { torsoPivot, headPivot, armL, armR, legL, legR } = rig.joints;
  const { phone, cup, bottle } = rig.props;
  const seated = mode === "sit" && !walking;

  /** @type {{ lean: number, headX: number, armL: [number, number, number], armR: [number, number, number], elbowL: number, elbowR: number, hipL: [number, number, number], hipR: [number, number, number], kneeL: number, kneeR: number, prop: "phone" | "coffee" | "water" | null }} */
  const pose = {
    lean: 0,
    headX: 0,
    armL: [0, 0, -0.08],
    armR: [0, 0, 0.08],
    elbowL: 0.1,
    elbowR: 0.1,
    hipL: [0, 0, -0.02],
    hipR: [0, 0, 0.02],
    kneeL: 0,
    kneeR: 0,
    prop: null,
  };

  if (mode === "walk" || walking) {
    const swing = Math.sin(now / 95) * 0.55;
    pose.hipL = [swing, 0, -0.02];
    pose.hipR = [-swing, 0, 0.02];
    pose.kneeL = -Math.max(0, -swing) * 0.9;
    pose.kneeR = -Math.max(0, swing) * 0.9;
    pose.armL = [-swing * 0.7, 0, -0.1];
    pose.armR = carrying ? [0.17, 0, 0.13] : [swing * 0.7, 0, 0.1];
    pose.elbowL = 0.25;
    pose.elbowR = carrying ? 1.38 : 0.25;
    pose.lean = -0.04;
    pose.prop = carrying;
  } else if (mode === "stand") {
    const sway = breathe(now, 900, 0.03);
    pose.hipL = [-0.03, 0, -0.02 + sway];
    pose.hipR = [0.03, 0, 0.02 - sway];
    pose.kneeL = 0.05;
    pose.kneeR = 0.05;
    pose.armL = [0.15, 0, -0.14];
    pose.armR = [0.15, 0, 0.14];
    pose.elbowL = 0.35;
    pose.elbowR = carrying ? 1.37 : 0.35;
    pose.lean = 0.02;
    pose.prop = carrying;
  } else {
    // The thigh rests on the cushion and angles down toward the free space
    // under the desk. The shin then reaches the same floor as the standing rig.
    pose.hipL = [1.48, 0.04, -0.03];
    pose.hipR = [1.48, -0.04, 0.03];
    pose.kneeL = -1.48;
    pose.kneeR = -1.48;
    pose.lean = 0.04;

    if (posture === "phone") {
      pose.lean = -0.10;
      pose.headX = 0.19;
      pose.armL = [0.68, 0, -0.13];
      pose.armR = [0.68, 0, 0.13];
      pose.elbowL = 1.53;
      pose.elbowR = 1.53;
      pose.prop = "phone";
    } else if (posture === "minesweeper") {
      pose.headX = 0.07;
    } else if (posture === "coffee" || posture === "water") {
      const sip = Math.max(0, Math.sin(now / 1500)) ** 2;
      pose.armR = [0.51, 0.25 + sip * 0.45, 0.12];
      pose.elbowR = 1.14 + sip * 0.96;
      pose.headX = -sip * 0.09;
      pose.prop = posture;
    } else if (posture === "work") {
      pose.headX = 0.05;
    } else {
      pose.lean = -0.015 + breathe(now, 1300, 0.012);
    }
  }

  torsoPivot.position.z = seated ? -0.057 : 0;
  legL.hip.position.y = legR.hip.position.y = seated ? 0.048 : -0.026;
  torsoPivot.rotation.set(pose.lean, 0, 0);
  headPivot.rotation.set(pose.headX, 0, 0);
  armL.shoulder.rotation.set(...pose.armL);
  armR.shoulder.rotation.set(...pose.armR);
  armL.elbow.rotation.set(pose.elbowL, 0, 0);
  armR.elbow.rotation.set(pose.elbowR, 0, 0);
  legL.hip.rotation.set(...pose.hipL);
  legR.hip.rotation.set(...pose.hipR);
  legL.knee.rotation.set(pose.kneeL, 0, 0);
  legR.knee.rotation.set(pose.kneeR, 0, 0);
  legL.foot.rotation.set(seated ? 0 : -0.56 * (pose.hipL[0] + pose.kneeL), 0.035, 0);
  legR.foot.rotation.set(seated ? 0 : -0.56 * (pose.hipR[0] + pose.kneeR), -0.035, 0);

  if (seated && (posture === "work" || posture === "minesweeper")) {
    // Keys are 0.817 m above the floor, 0.43 m ahead of the seat centre.
    const typing = posture === "work" ? breathe(now, 130, 0.009) : 0;
    reachFromSeat(armL, torsoPivot, -1, -0.195, 0.846 + typing, -0.421);
    if (posture === "minesweeper") {
      const click = Math.max(0, Math.sin(now / 160)) * 0.008;
      reachFromSeat(armR, torsoPivot, 1, 0.353, 0.864 - click, -0.420);
    } else {
      reachFromSeat(armR, torsoPivot, 1, 0.078, 0.846 - typing, -0.421);
    }
  } else if (seated && posture !== "phone") {
    reachFromSeat(armL, torsoPivot, -1, -0.139, 0.725, -0.133);
    if (!pose.prop) reachFromSeat(armR, torsoPivot, 1, 0.139, 0.725, -0.133);
  }

  phone.visible = pose.prop === "phone";
  cup.visible = pose.prop === "coffee";
  bottle.visible = pose.prop === "water";
  const prop = pose.prop === "phone" ? phone : pose.prop === "coffee" ? cup : pose.prop === "water" ? bottle : null;
  if (prop) {
    armR.elbow.getWorldQuaternion(wristRotation).invert();
    const isPhone = prop === phone;
    heldRotation.setFromEuler(heldEuler.set(isPhone ? 0.38 : 0.06, rig.group.rotation.y, 0));
    prop.quaternion.copy(wristRotation).multiply(heldRotation);
    prop.position.set(isPhone ? -0.012 : 0.017, -RIG.forearm - 0.03, isPhone ? 0.045 : 0.030);
  }
}
