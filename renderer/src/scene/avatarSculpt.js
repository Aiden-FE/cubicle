import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/** @typedef {import("./employeeLook.js").EmployeeLook} EmployeeLook */
/** @typedef {[number, number, number]} Point */
/** @typedef {[y: number, halfWidth: number, halfDepth: number, centerZ?: number]} Ring */
/** @typedef {string | number | THREE.Color} Tint */
/** @typedef {"overshirt" | "cardigan" | "workwear" | "knit" | "flight" | "wrap" | "blazer" | "vest"} Garment */
/** @typedef {{ garment: Garment, fabric: string, trim: string, waist: number, jaw: number, scalp: number, shoes: "trainer" | "loafer" | "boot" }} Costume */

const IVORY = "#eee2cc";
const AMBER = "#c39251";
const INK = "#283333";

// Render-only cuts and fabric dyes. Persisted appearance IDs, complexion,
// accessories and style choices are still owned by employeeLook.js.
/** @type {Record<string, Costume>} */
const COSTUMES = {
  lin: { garment: "overshirt", fabric: "#32646c", trim: "#83a8a4", waist: 0.86, jaw: 0.88, scalp: 1.02, shoes: "trainer" },
  su: { garment: "cardigan", fabric: "#73816b", trim: "#c3b58f", waist: 0.76, jaw: 0.76, scalp: 0.92, shoes: "loafer" },
  chen: { garment: "workwear", fabric: "#b77736", trim: "#e2b36c", waist: 0.93, jaw: 0.99, scalp: 1.02, shoes: "boot" },
  zhou: { garment: "knit", fabric: "#b69d96", trim: "#eee0cc", waist: 0.78, jaw: 0.72, scalp: 0.95, shoes: "loafer" },
  wu: { garment: "flight", fabric: "#354e44", trim: "#8a9a70", waist: 0.91, jaw: 0.9, scalp: 0.98, shoes: "trainer" },
  zhao: { garment: "wrap", fabric: "#9c564b", trim: "#d7997e", waist: 0.76, jaw: 0.8, scalp: 0.92, shoes: "boot" },
  qin: { garment: "blazer", fabric: "#34454c", trim: "#768887", waist: 0.84, jaw: 0.95, scalp: 0.97, shoes: "loafer" },
  he: { garment: "vest", fabric: "#a98b59", trim: "#e3be7e", waist: 0.85, jaw: 0.82, scalp: 0.96, shoes: "trainer" },
};

/** @param {Tint} tint @param {number} lightness */
function shade(tint, lightness) {
  return new THREE.Color(tint).offsetHSL(0, 0, lightness);
}

/**
 * Each rigid part is one indexed mesh with vertex colors. Even zoom details
 * follow a joint with one draw call, and the scene can dispose every mesh
 * independently when an employee changes appearance or leaves.
 */
class Sculpt {
  /** @type {THREE.BufferGeometry[]} */
  pieces = [];

  /** @param {THREE.BufferGeometry} geometry @param {Tint} tint */
  add(geometry, tint) {
    const color = new THREE.Color(tint);
    const count = geometry.getAttribute("position").count;
    const rgb = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) color.toArray(rgb, i * 3);
    geometry.deleteAttribute("uv");
    geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
    this.pieces.push(geometry);
  }

  /** @param {Tint} tint @param {Point} at @param {Point} size @param {Point} [angles] */
  oval(tint, at, size, angles = [0, 0, 0]) {
    const geometry = new THREE.SphereGeometry(1, 12, 8);
    geometry.scale(...size).rotateX(angles[0]).rotateY(angles[1]).rotateZ(angles[2]).translate(...at);
    this.add(geometry, tint);
  }

  /** @param {Tint} tint @param {Point[]} points @param {number} radius */
  line(tint, points, radius) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    this.add(new THREE.TubeGeometry(curve, Math.max(5, (points.length - 1) * 3), radius, 5, false), tint);
  }

  /** @param {Tint} tint @param {Point[]} points @param {boolean} [rear] */
  panel(tint, points, rear = false) {
    const geometry = new THREE.BufferGeometry();
    const triangles = [];
    for (let i = 1; i < points.length - 1; i += 1) triangles.push(0, rear ? i : i + 1, rear ? i + 1 : i);
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
    geometry.setIndex(triangles);
    geometry.computeVertexNormals();
    this.add(geometry, tint);
  }

  /** @param {Tint} tint @param {Ring[]} rings @param {number} [power] @param {number} [slices] */
  loft(tint, rings, power = 1, slices = 20) {
    const low = rings[0];
    const high = rings[rings.length - 1];
    const geometry = ringSurface(rings.length, slices, (i, angle) => ringPoint(rings[i], angle, power), [0, low[0], low[3] ?? 0], [0, high[0], high[3] ?? 0]);
    this.add(geometry, tint);
  }

  /** @param {THREE.Object3D} parent @param {string} name @param {number} [roughness] */
  finish(parent, name, roughness = 0.84) {
    const geometry = mergeGeometries(this.pieces);
    for (const piece of this.pieces) piece.dispose();
    if (!geometry) throw new Error(`Incompatible avatar sculpt geometry: ${name}`);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness }));
    mesh.name = name;
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  }
}

/** @param {number} value @param {number} power */
function signedPower(value, power) {
  return Math.sign(value) * Math.abs(value) ** power;
}

/** @param {Ring} ring @param {number} angle @param {number} power @returns {Point} */
function ringPoint([y, width, depth, center = 0], angle, power) {
  return [width * signedPower(Math.sin(angle), power), y, center - depth * signedPower(Math.cos(angle), power)];
}

/**
 * Closed cross-sections, ordered from bottom to top. Nonuniform rings let a
 * coat shoulder slope into its collar or a face narrow past the cheekbones.
 * @param {number} rings @param {number} slices @param {(i: number, angle: number) => Point} point
 * @param {Point} bottom @param {Point} top
 */
function ringSurface(rings, slices, point, bottom, top) {
  const geometry = new THREE.BufferGeometry();
  const vertices = [];
  const indices = [];
  for (let j = 0; j < rings; j += 1) {
    for (let i = 0; i < slices; i += 1) {
      vertices.push(...point(j, i / slices * Math.PI * 2));
      if (j + 1 < rings) {
        const a = j * slices + i;
        const b = j * slices + (i + 1) % slices;
        indices.push(a, a + slices, b, b, a + slices, b + slices);
      }
    }
  }
  const bottomIndex = vertices.length / 3;
  const topIndex = bottomIndex + 1;
  vertices.push(...bottom, ...top);
  const last = (rings - 1) * slices;
  for (let i = 0; i < slices; i += 1) {
    const next = (i + 1) % slices;
    indices.push(bottomIndex, i, next, topIndex, last + next, last + i);
  }
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** @param {EmployeeLook} look */
export function costumeFor(look) {
  const costume = Object.hasOwn(COSTUMES, look.id) ? COSTUMES[look.id] : { ...COSTUMES.lin, fabric: look.top };
  const shoulderWidth = (look.build === "broad" ? 0.202 : look.build === "slim" ? 0.164 : 0.181) * look.height;
  const legWidth = look.build === "broad" ? 1.06 : look.build === "slim" ? 0.90 : 1;
  return { ...costume, shoulderWidth, legWidth, fabricShadow: shade(costume.fabric, -0.075), skinShadow: shade(look.skin, -0.14) };
}

/** @typedef {ReturnType<typeof costumeFor>} Outfit */

/** @param {THREE.Group} parent @param {EmployeeLook} look @param {Outfit} outfit */
export function sculptHips(parent, look, outfit) {
  const sculpt = new Sculpt();
  const w = 0.157 * outfit.legWidth;
  sculpt.loft(look.bottom, [[-0.020, w * 0.69, 0.048, -0.026], [-0.005, w, 0.069, -0.017], [0.048, w, 0.079, -0.012], [0.102, w * 0.89, 0.079, -0.006], [0.125, w * 0.78, 0.068, -0.006]], 0.79);
  return sculpt.finish(parent, "Tailored trouser seat");
}

/** @param {THREE.Group} parent @param {EmployeeLook} look @param {Outfit} outfit @param {number} shoulderY */
export function sculptTorso(parent, look, outfit, shoulderY) {
  const sculpt = new Sculpt();
  const { garment, fabric, trim, shoulderWidth: w, waist } = outfit;
  const fabricShadow = outfit.fabricShadow;
  const h = shoulderY;
  const core = garment === "vest" ? IVORY : fabric;
  const depth = garment === "workwear" || garment === "flight" ? 0.104 : 0.095;
  /** @type {Ring[]} */
  const rings = [
    [-0.023, w * waist * 0.93, 0.080], [0.006, w * waist, 0.086], [h * 0.24, w * waist * 0.94, 0.089],
    [h * 0.54, w * 0.89, depth, -0.001], [h * 0.74, w, depth, -0.006],
    [h * 0.87, w * 1.03, depth * 0.88, -0.007], [h * 0.95, w * 0.86, 0.071, -0.004],
    [h, 0.061, 0.060], [h + 0.012, 0.048, 0.049],
  ];
  sculpt.loft(core, rings, 0.76, 24);

  /** @param {number} y @param {number} angle @param {number} [offset] */
  function onCloth(y, angle, offset = 0.0015) {
    const index = rings.findIndex((ring) => ring[0] >= y);
    const end = index === -1 ? rings.length - 1 : Math.max(1, index);
    const upper = rings[end];
    const lower = rings[end - 1];
    const t = THREE.MathUtils.clamp((y - lower[0]) / (upper[0] - lower[0]), 0, 1);
    return ringPoint([y, THREE.MathUtils.lerp(lower[1], upper[1], t) + offset, THREE.MathUtils.lerp(lower[2], upper[2], t) + offset, THREE.MathUtils.lerp(lower[3] ?? 0, upper[3] ?? 0, t)], angle, 0.76);
  }

  const ribbed = garment === "knit" || garment === "flight" || garment === "cardigan";
  const collar = ribbed ? fabricShadow : garment === "wrap" ? trim : fabric;
  sculpt.loft(collar, [[h - 0.025, 0.068, 0.064], [h + 0.010, 0.064, 0.060], [h + (ribbed ? 0.031 : 0.043), 0.049, 0.047], [h + 0.043, 0.044, 0.042]], 0.86);

  // Rear-facing detail carries most of the outfit read at office scale.
  if (garment === "vest") {
    const vestRings = rings.slice(0, 7).map(([y, x, z, c]) => /** @type {Ring} */ ([y + 0.008, x + 0.006, z + 0.006, c]));
    vestRings.push([h - 0.002, 0.067, 0.065]);
    sculpt.loft(fabric, vestRings, 0.76, 24);
    for (const side of [-1, 1]) {
      sculpt.line(trim, [onCloth(h * 0.96, side * 1.05, 0.017), onCloth(h * 0.84, side * 1.49, 0.017), onCloth(h * 0.58, side * 1.61, 0.017)], 0.005);
    }
    sculpt.line(trim, [onCloth(h * 0.69, 2.23, 0.012), onCloth(h * 0.65, Math.PI, 0.012), onCloth(h * 0.69, 4.05, 0.012)], 0.0035);
  } else if (garment === "wrap") {
    sculpt.line(trim, [onCloth(h * 0.88, 2.3), onCloth(h * 0.76, 2.7), onCloth(h * 0.57, 3.15), onCloth(h * 0.33, 3.6), onCloth(h * 0.25, 4.0)], 0.006);
    sculpt.line(fabricShadow, [onCloth(h * 0.25, 1.7), onCloth(h * 0.24, 2.45), onCloth(h * 0.24, Math.PI), onCloth(h * 0.24, 4.11), onCloth(h * 0.25, 4.6)], 0.008);
  } else if (garment === "blazer") {
    sculpt.line(fabricShadow, [onCloth(h * 0.91, Math.PI), onCloth(h * 0.73, Math.PI), onCloth(h * 0.53, Math.PI), onCloth(h * 0.24, Math.PI), onCloth(h * 0.05, Math.PI)], 0.0035);
    sculpt.panel(fabricShadow, [onCloth(h * 0.05, 2.95, 0.004), onCloth(h * 0.05, 3.18, 0.004), onCloth(h * 0.25, 3.14, 0.004)], true);
  } else if (ribbed) {
    const weltY = garment === "knit" ? h * 0.73 : h * 0.81;
    if (garment !== "cardigan") {
      sculpt.line(trim, [onCloth(weltY, 1.43), onCloth(weltY - 0.013, 2.03), onCloth(weltY - 0.021, 2.6), onCloth(weltY - 0.021, Math.PI), onCloth(weltY - 0.021, 3.68), onCloth(weltY - 0.013, 4.25), onCloth(weltY, 4.85)], garment === "knit" ? 0.010 : 0.0045);
    } else {
      for (const angle of [2.58, 2.86, 3.42, 3.70]) {
        sculpt.line(shade(fabric, 0.035), [onCloth(h * 0.25, angle), onCloth(h * 0.52, angle), onCloth(h * 0.75, angle), onCloth(h * 0.89, angle)], 0.0032);
      }
    }
    sculpt.loft(fabricShadow, [[-0.026, w * waist * 0.91, 0.079], [-0.014, w * waist * 0.99, 0.086], [0.009, w * waist * 1.01, 0.089], [0.023, w * waist * 0.995, 0.087]], 0.76, 24);
  } else {
    const yokeY = h * (garment === "workwear" ? 0.83 : 0.74);
    const yoke = garment === "workwear" ? trim : fabricShadow;
    sculpt.line(yoke, [onCloth(yokeY + 0.014, 1.6), onCloth(yokeY, 2.12), onCloth(yokeY - 0.013, 2.64), onCloth(yokeY - 0.015, Math.PI), onCloth(yokeY - 0.013, 3.64), onCloth(yokeY, 4.16), onCloth(yokeY + 0.014, 4.68)], 0.0055);
    if (garment === "overshirt") {
      sculpt.line(shade(fabric, 0.035), [onCloth(yokeY - 0.02, 3.05), onCloth(h * 0.49, 3.08), onCloth(h * 0.14, 3.10)], 0.004);
    } else {
      sculpt.line(fabricShadow, [onCloth(h * 0.69, 2.56), onCloth(h * 0.68, 2.8), onCloth(h * 0.70, 3.02)], 0.004);
    }
  }

  if (garment === "blazer" || garment === "cardigan" || garment === "overshirt" || garment === "vest") {
    const v = garment === "blazer" ? 0.45 : 0.62;
    const neckLeft = onCloth(h, -0.58, 0.008);
    const neckRight = onCloth(h, 0.58, 0.008);
    const frontY = h * v;
    sculpt.panel(IVORY, [onCloth(frontY, 0, 0.013), onCloth(h * 0.84, 0.38, 0.013), neckRight, neckLeft, onCloth(h * 0.84, -0.38, 0.013)]);
    for (const side of [-1, 1]) {
      sculpt.line(garment === "cardigan" ? trim : shade(fabric, 0.085), [onCloth(h, side * 0.63, 0.014), onCloth(h * 0.86, side * 0.53, 0.012), onCloth(frontY, 0, 0.017)], garment === "blazer" ? 0.011 : 0.0065);
    }
  }
  if (look.decor === "tie") {
    const y = h - 0.052;
    sculpt.oval(AMBER, [0, y, -0.076], [0.018, 0.021, 0.013]);
    sculpt.panel(AMBER, [[0, y - 0.207, -0.116], [0.023, y - 0.173, -0.117], [0.011, y - 0.007, -0.096], [-0.011, y - 0.007, -0.096], [-0.023, y - 0.173, -0.117]]);
  } else if (garment === "flight" || garment === "workwear") {
    sculpt.line(fabricShadow, [onCloth(0.038, 0), onCloth(h * 0.35, 0), onCloth(h * 0.65, 0), onCloth(h * 0.92, 0)], 0.004);
    for (const side of [-1, 1]) {
      const y = h * (garment === "workwear" ? 0.68 : 0.25);
      sculpt.line(trim, [onCloth(y - 0.017, side * 0.34), onCloth(y, side * 0.58), onCloth(y + 0.006, side * 0.83)], 0.005);
    }
  } else if (garment === "wrap") {
    sculpt.line(trim, [onCloth(h * 0.95, -0.42), onCloth(h * 0.75, -0.09), onCloth(h * 0.52, 0.41), onCloth(h * 0.25, 0.86)], 0.008);
  }
  if (garment !== "knit" && garment !== "wrap") {
    for (const y of [0.095, 0.179, 0.266]) {
      const [x, cy, z] = onCloth(y, 0.11, 0.009);
      sculpt.oval(garment === "workwear" ? AMBER : fabricShadow, [x, cy, z], [0.008, 0.008, 0.0035]);
    }
  }
  sculpt.finish(parent, `${garment} torso`);
}

/** @param {THREE.Group} parent @param {EmployeeLook} look @param {Outfit} outfit */
export function sculptHead(parent, look, outfit) {
  const sculpt = new Sculpt();
  const { jaw, scalp, skinShadow } = outfit;
  const skin = look.skin;
  const hair = look.hair;
  const hairLight = shade(hair, 0.061);
  const hairShade = shade(hair, -0.035);
  sculpt.loft(skin, [[-0.017, 0.052, 0.047], [0.020, 0.045, 0.044], [0.053, 0.043, 0.042], [0.088, 0.052, 0.047, -0.005]], 0.94);
  sculpt.loft(skin, [
    [0.047, 0.036 * jaw, 0.028, -0.035], [0.062, 0.068 * jaw, 0.056, -0.017],
    [0.084, 0.096 * jaw, 0.077, -0.005], [0.109, 0.101 * scalp, 0.092, 0.002],
    [0.151, 0.110 * scalp, 0.105, 0.002], [0.192, 0.105 * scalp, 0.103, 0.004],
    [0.222, 0.094 * scalp, 0.091, 0.006], [0.250, 0.069 * scalp, 0.066, 0.008],
    [0.266, 0.031 * scalp, 0.033, 0.008],
  ], 0.82, 28);

  // Small planes and asymmetric massing suggest real features under raking light.
  const eyeHeight = look.id === "qin" ? 0.157 : 0.159;
  for (const side of [-1, 1]) {
    const eyeX = side * 0.044 * scalp;
    sculpt.oval(skin, [side * 0.107 * scalp, 0.127, 0.007], [0.020, 0.033, 0.022], [0.20, 0, -side * 0.12]);
    sculpt.oval(skinShadow, [side * 0.122 * scalp, 0.131, -0.002], [0.008, 0.018, 0.011], [0.14, 0, 0]);
    sculpt.oval(skin, [side * 0.059 * scalp, 0.123, -0.081], [0.033, 0.022, 0.016]);
    sculpt.oval(shade(skin, -0.06), [eyeX, eyeHeight, -0.096], [0.025, 0.010, 0.010], [0, side * 0.16, side * 0.065]);
    sculpt.oval(IVORY, [eyeX, eyeHeight - 0.001, -0.104], [0.019, 0.007, 0.004], [0, side * 0.14, side * 0.065]);
    sculpt.oval(INK, [eyeX + 0.001, eyeHeight, -0.108], [0.008, 0.007, 0.003]);
    sculpt.line(hairShade, [[eyeX - 0.020, eyeHeight + 0.019, -0.098], [eyeX, eyeHeight + 0.023, -0.105], [eyeX + 0.020, eyeHeight + 0.020, -0.098]], look.id === "qin" ? 0.0048 : 0.0035);
  }
  sculpt.oval(skin, [0, 0.143, -0.101], [0.018, 0.031, 0.018], [-0.27, 0, 0]);
  sculpt.oval(skin, [0, 0.125, -0.118], [0.022, 0.012, 0.014]);
  sculpt.line(shade(skin, -0.19), [[-0.024 * jaw, 0.092, -0.089], [0, 0.089, -0.098], [0.024 * jaw, 0.093, -0.090]], 0.0028);

  const style = look.hairStyle;
  const buzz = style === "buzz";
  const sweep = look.id === "qin" ? -1 : 1;
  const hairHeight = buzz ? 0.132 : 0.139;
  const hairWidth = (buzz ? 0.118 : 0.119) * scalp;
  /** @param {number} angle */
  function hairline(angle) {
    const rear = (1 - Math.cos(angle)) / 2;
    const temple = Math.abs(Math.sin(angle)) ** 5;
    const fringe = style === "long" ? 0.21 : style === "short" && !buzz ? 0.11 * Math.sin(sweep * angle + 0.7) : 0;
    return (buzz ? 1.08 : 1.11) + 0.99 * rear + fringe - 0.22 * temple;
  }
  /** @param {number} angle @param {number} u @param {number} [offset] @returns {Point} */
  function crown(angle, u, offset = 0) {
    const phi = u * hairline(angle);
    const wave = style === "curly" ? 0.008 * Math.sin(9 * angle + 5 * u) * Math.sin(phi) : 0;
    return [
      (hairWidth + wave + offset) * Math.sin(phi) * Math.sin(angle),
      0.155 + (hairHeight + wave + offset) * Math.cos(phi),
      0.009 - (0.118 + wave + offset) * Math.sin(phi) * Math.cos(angle),
    ];
  }
  sculpt.add(ringSurface(10, 32, (i, angle) => crown(angle, 1 - i * 0.108), [0, 0.128, 0.009], [0, 0.155 + hairHeight, 0.009]), hair);

  if (buzz) {
    // The fade band is a shallow ribbon, with the dark hairline uninterrupted.
    for (const angle of [1.51, 1.81, 2.11, 2.41, 2.71, 3.01, 3.31, 3.61, 3.91, 4.21, 4.51, 4.81]) {
      sculpt.line(hairLight, [crown(angle - 0.025, 0.97, 0.001), crown(angle, 0.89, 0.001), crown(angle + 0.028, 0.81, 0.001)], 0.0018);
    }
  } else if (style === "curly") {
    for (const [angle, u, size] of [[-2.5, 0.68, 0.029], [-1.7, 0.61, 0.031], [-0.9, 0.80, 0.037], [-0.22, 0.78, 0.032], [0.35, 0.89, 0.034], [1.1, 0.73, 0.038], [1.8, 0.66, 0.029], [2.35, 0.76, 0.028], [2.87, 0.86, 0.026], [3.45, 0.80, 0.029], [3.98, 0.86, 0.025]]) {
      sculpt.oval(hair, crown(angle, u, -0.008), [size, size * 0.76, size * 0.90], [0.24, angle, 0.48]);
      const [x, y, z] = crown(angle, u, 0.017);
      sculpt.line(hairLight, [[x - 0.009, y - 0.002, z], [x - 0.003, y + 0.010, z + 0.004], [x + 0.007, y + 0.006, z + 0.005]], 0.0025);
    }
  } else {
    for (const angle of [-2.66, -2.08, -1.53, -1.02, -0.51, 0.04, 0.59, 1.16, 1.77, 2.33, 2.85]) {
      sculpt.line(hairLight, [crown(angle - sweep * 0.68, 0.28, 0.002), crown(angle - sweep * 0.46, 0.52, 0.002), crown(angle - sweep * 0.21, 0.73, 0.002), crown(angle, 0.93, 0.002)], look.id === "qin" ? 0.0040 : 0.0031);
    }
    if (style === "short") {
      sculpt.oval(hair, [0.024 * sweep, 0.242, -0.045], [0.084, 0.039, 0.066], [-0.24, 0, sweep * 0.13]);
      sculpt.line(hairShade, [[-0.060 * sweep, 0.239, -0.078], [-0.054 * sweep, 0.266, -0.039], [-0.038 * sweep, 0.282, 0.008]], 0.0032);
    }
  }

  if (style === "ponytail") {
    sculpt.oval(AMBER, [0.025, 0.197, 0.118], [0.029, 0.025, 0.020], [0.33, 0, 0]);
    sculpt.oval(hair, [0.037, 0.126, 0.148], [0.041, 0.091, 0.041], [0.41, 0, 0.23]);
    sculpt.oval(hair, [0.065, 0.055, 0.150], [0.027, 0.056, 0.026], [-0.21, 0, 0.46]);
    sculpt.line(hairLight, [[0.033, 0.184, 0.158], [0.043, 0.128, 0.186], [0.059, 0.080, 0.181], [0.076, 0.038, 0.171]], 0.0045);
  } else if (style === "bun") {
    sculpt.oval(hair, [-0.014, 0.231, 0.115], [0.059, 0.054, 0.049], [0.1, 0, 0.35]);
    sculpt.line(hairLight, [[-0.057, 0.252, 0.133], [-0.032, 0.264, 0.152], [-0.007, 0.243, 0.165], [-0.016, 0.211, 0.158], [-0.043, 0.221, 0.149]], 0.005);
    sculpt.line(AMBER, [[-0.062, 0.209, 0.138], [-0.021, 0.225, 0.168], [0.023, 0.240, 0.146]], 0.005);
    for (const side of [-1, 1]) sculpt.oval(AMBER, [side * 0.116, 0.103, -0.004], [0.008, 0.010, 0.008]);
  } else if (style === "long") {
    sculpt.oval(hair, [0.012, 0.061, 0.080], [0.108, 0.134, 0.061], [0.21, 0, -0.11]);
    sculpt.oval(hair, [-0.081, 0.060, 0.047], [0.039, 0.123, 0.039], [0.12, 0, 0.21]);
    sculpt.oval(hair, [0.083, 0.043, 0.061], [0.036, 0.126, 0.038], [0.16, 0, -0.14]);
    for (const x of [-0.077, -0.047, -0.013, 0.024, 0.061, 0.087]) {
      sculpt.line(hairLight, [[x * 0.8, 0.183, 0.105], [x, 0.133, 0.128], [x + 0.006, 0.066, 0.143 - Math.abs(x) * 0.25], [x + 0.020, -0.028, 0.124 - Math.abs(x) * 0.30]], 0.0038);
    }
  }

  if (look.decor === "glasses") {
    const frame = look.id === "su" ? "#735038" : "#40383b";
    for (const side of [-1, 1]) {
      const x = side * 0.047 * scalp;
      const y = eyeHeight;
      sculpt.line(frame, [[x - 0.032, y + 0.013, -0.112], [x - 0.025, y - 0.020, -0.117], [x + 0.025, y - 0.020, -0.117], [x + 0.032, y + 0.013, -0.112], [x, y + 0.020, -0.117], [x - 0.032, y + 0.013, -0.112]], 0.0042);
      sculpt.line(frame, [[side * 0.077, y + 0.013, -0.112], [side * 0.107, y + 0.012, -0.071], [side * 0.116, y - 0.004, 0.012]], 0.0048);
    }
    sculpt.line(frame, [[-0.015, eyeHeight + 0.009, -0.118], [0, eyeHeight + 0.014, -0.122], [0.015, eyeHeight + 0.009, -0.118]], 0.0038);
  } else if (look.decor === "headset") {
    const band = Array.from({ length: 11 }, (_, i) => {
      const angle = i / 10 * Math.PI;
      return /** @type {Point} */ ([0.126 * Math.cos(angle), 0.147 + 0.157 * Math.sin(angle), 0.025]);
    });
    sculpt.line(INK, band, 0.011);
    sculpt.line(outfit.trim, band.map(([x, y, z]) => [x * 1.026, y + 0.005, z + 0.008]), 0.004);
    for (const side of [-1, 1]) {
      sculpt.oval(INK, [side * 0.117, 0.134, 0.012], [0.027, 0.049, 0.036]);
      sculpt.oval(outfit.trim, [side * 0.138, 0.134, 0.012], [0.012, 0.037, 0.028]);
      sculpt.oval(INK, [side * 0.146, 0.134, 0.012], [0.009, 0.024, 0.019]);
    }
    sculpt.line(INK, [[-0.138, 0.113, -0.012], [-0.123, 0.091, -0.062], [-0.076, 0.084, -0.111]], 0.0045);
    sculpt.oval(INK, [-0.069, 0.085, -0.117], [0.014, 0.006, 0.006]);
  } else if (look.decor === "cap") {
    const cap = "#42605a";
    const capTrim = "#769083";
    sculpt.loft(cap, [[0.218, 0.117, 0.115, 0.004], [0.231, 0.126, 0.125, 0.004], [0.267, 0.123, 0.120, 0.003], [0.295, 0.094, 0.090, 0.003], [0.316, 0.042, 0.042, 0.002]], 0.88, 28);
    sculpt.oval(cap, [0, 0.222, -0.118], [0.111, 0.012, 0.071], [0.14, 0, 0]);
    sculpt.oval(capTrim, [0, 0.316, 0.003], [0.014, 0.008, 0.014]);
    sculpt.line(capTrim, [[-0.101, 0.240, 0.065], [-0.080, 0.243, 0.103], [0, 0.240, 0.131], [0.080, 0.243, 0.103], [0.101, 0.240, 0.065]], 0.0035);
    sculpt.line(capTrim, [[0, 0.319, 0.012], [0, 0.303, 0.074], [0, 0.273, 0.119], [0, 0.244, 0.130]], 0.0032);
    sculpt.oval(AMBER, [0.022, 0.234, 0.125], [0.025, 0.011, 0.007]);
  }
  sculpt.finish(parent, `${style} hair and face`, 0.75);
}

/**
 * @param {THREE.Group} shoulder @param {THREE.Group} elbow @param {EmployeeLook} look @param {Outfit} outfit
 * @param {number} side @param {number} upperLength @param {number} lowerLength
 */
export function sculptArm(shoulder, elbow, look, outfit, side, upperLength, lowerLength) {
  const { garment, fabric, fabricShadow, trim } = outfit;
  const short = garment === "workwear";
  const rolled = garment === "overshirt" || short;
  const sleeve = garment === "vest" ? IVORY : fabric;
  const top = new Sculpt();
  const upper = upperLength;
  top.loft(rolled ? look.skin : sleeve, [[-upper - 0.022, 0.026, 0.026], [-upper, 0.039, 0.037], [-upper * 0.71, 0.048, 0.043], [-upper * 0.37, 0.060, 0.054], [-0.007, 0.060, 0.058], [0.038, 0.037, 0.044]], 0.93, 16);
  if (rolled) {
    const hem = short ? -upper * 0.65 : -upper * 0.87;
    top.loft(sleeve, [[hem - 0.007, 0.045, 0.044], [hem + 0.008, 0.053, 0.049], [-upper * 0.42, 0.064, 0.060], [-0.010, 0.066, 0.064], [0.045, 0.042, 0.049]], 0.90, 16);
    top.loft(short ? trim : fabricShadow, [[hem - 0.015, 0.047, 0.045], [hem - 0.007, 0.051, 0.049], [hem + 0.010, 0.054, 0.052], [hem + 0.017, 0.053, 0.051]], 0.9, 16);
  }
  if (garment === "flight" && side === 1) {
    top.oval(trim, [0.031, -0.086, 0.044], [0.028, 0.033, 0.009], [0, 0.53, 0]);
    top.line(fabricShadow, [[0.019, -0.092, 0.052], [0.033, -0.083, 0.054], [0.046, -0.077, 0.045]], 0.0037);
  }
  top.finish(shoulder, `${garment} shoulder`);

  const forearm = new Sculpt();
  const lower = lowerLength;
  forearm.loft(rolled ? look.skin : sleeve, [[-lower - 0.004, 0.026, 0.025], [-lower + 0.026, 0.030, 0.030], [-lower * 0.61, 0.037, 0.037], [-lower * 0.29, 0.046, 0.044], [-0.020, 0.044, 0.043], [0.028, 0.031, 0.029]], 0.91, 16);
  if (!rolled) {
    const cuff = garment === "blazer" ? IVORY : garment === "vest" ? trim : fabricShadow;
    forearm.loft(cuff, [[-lower - 0.008, 0.025, 0.025], [-lower + 0.005, 0.032, 0.031], [-lower + 0.036, 0.034, 0.034], [-lower + 0.043, 0.033, 0.032]], 0.88, 16);
    if (garment === "blazer" || garment === "cardigan") {
      for (const y of [-lower + 0.036, -lower + 0.056]) forearm.oval(trim, [side * 0.014, y, 0.032], [0.005, 0.006, 0.004]);
    }
  } else if (side === -1) {
    forearm.loft(INK, [[-lower + 0.024, 0.031, 0.031], [-lower + 0.044, 0.034, 0.034]], 0.86, 14);
    forearm.oval(AMBER, [0, -lower + 0.035, 0.034], [0.018, 0.014, 0.006]);
  }
  forearm.finish(elbow, `${garment} forearm`);

  const palm = new Sculpt();
  palm.loft(look.skin, [[-0.055, 0.020, 0.012], [-0.044, 0.032, 0.017], [-0.016, 0.036, 0.024], [0.005, 0.030, 0.022], [0.022, 0.024, 0.021]], 0.81, 16);
  palm.oval(look.skin, [-side * 0.029, -0.021, 0.012], [0.013, 0.029, 0.015], [0.2, 0, -side * 0.48]);
  for (const finger of [-1, 0, 1]) {
    const x = finger * 0.013;
    palm.line(shade(look.skin, -0.064), [[x, -0.038, 0.016], [x, -0.050, 0.015]], 0.0015);
  }
  const hand = palm.finish(elbow, "Sculpted hand", 0.76);
  hand.position.y = -lower - 0.013;
  return hand;
}

/**
 * @param {THREE.Group} hip @param {THREE.Group} knee @param {EmployeeLook} look @param {Outfit} outfit
 * @param {number} side @param {number} thighLength @param {number} shinLength
 */
export function sculptLeg(hip, knee, look, outfit, side, thighLength, shinLength) {
  const cloth = look.bottom;
  const fold = shade(cloth, 0.046);
  const width = outfit.legWidth;
  const thigh = new Sculpt();
  const t = thighLength;
  thigh.loft(cloth, [[-t - 0.020, 0.040 * width, 0.038], [-t, 0.055 * width, 0.046], [-t * 0.72, 0.062 * width, 0.048, -0.004], [-t * 0.35, 0.073 * width, 0.052, -0.006], [-0.020, 0.078 * width, 0.052, -0.008], [0.062, 0.059 * width, 0.039, -0.008]], 0.85, 18);
  thigh.line(fold, [[side * 0.076 * width, -0.056, -0.013], [side * 0.072 * width, -t * 0.43, -0.011], [side * 0.056 * width, -t * 0.88, -0.009]], 0.0026);
  thigh.finish(hip, "Trouser thigh");

  const shin = new Sculpt();
  const s = shinLength;
  shin.loft(cloth, [[-s + 0.014, 0.033 * width, 0.035], [-s + 0.048, 0.039 * width, 0.039], [-s * 0.63, 0.045 * width, 0.044, 0.004], [-s * 0.34, 0.054 * width, 0.051, 0.004], [-s * 0.10, 0.054 * width, 0.049], [0.014, 0.049 * width, 0.045], [0.034, 0.035 * width, 0.035]], 0.80, 18);
  shin.line(fold, [[side * 0.051 * width, -0.080, -0.009], [side * 0.049 * width, -s * 0.50, -0.008], [side * 0.036 * width, -s + 0.062, -0.008]], 0.0026);
  shin.finish(knee, "Tapered trouser leg");

  const shoe = new Sculpt();
  const boot = outfit.shoes === "boot";
  const trainer = outfit.shoes === "trainer";
  const sole = trainer ? IVORY : shade(look.shoes, -0.03);
  const w = 0.056 * (0.7 + 0.3 * width);
  shoe.loft(sole, [[-0.052, w * 0.93, 0.110, -0.061], [-0.047, w, 0.116, -0.061], [-0.030, w, 0.115, -0.061], [-0.023, w * 0.97, 0.111, -0.061]], 0.70, 24);
  shoe.loft(look.shoes, [[-0.031, w, 0.116, -0.060], [-0.012, w, 0.114, -0.061], [0.006, w * 0.97, 0.099, -0.054], [0.024, w * 0.80, 0.053, -0.013], [boot ? 0.056 : 0.031, w * 0.71, 0.045, 0.002]], 0.83, 24);
  if (trainer || boot) {
    for (const z of [-0.095, -0.079, -0.063]) {
      const y = 0.014 + (z + 0.095) * 0.65;
      shoe.line(trainer ? IVORY : outfit.trim, [[-0.023, y - 0.003, z], [0, y + 0.002, z + 0.003], [0.023, y - 0.003, z]], 0.0026);
    }
    shoe.oval(trainer ? outfit.trim : AMBER, [0, 0.003, 0.050], [0.017, 0.020, 0.006]);
  } else {
    shoe.line(shade(look.shoes, 0.11), [[-0.037, 0.009, -0.067], [0, 0.017, -0.074], [0.037, 0.009, -0.067]], 0.004);
  }
  const foot = shoe.finish(knee, `${outfit.shoes} shoe`, 0.73);
  foot.position.y = -s;
  return foot;
}
