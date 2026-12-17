/**
 * Generate desktop and renderer logo assets from the approved SVG master.
 * The archive/proposal SVGs are inputs only and are never overwritten here.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceFile = path.join(root, "branding", "svg", "cubicle-app-icon.svg");
const assetsDir = path.join(root, "branding", "assets");
const pngDir = path.join(assetsDir, "png");
const publicDir = path.join(root, "renderer", "public");

const PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICNS_CHUNKS = [
  ["icp4", 16],
  ["icp5", 32],
  ["icp6", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
  ["ic11", 32],
  ["ic12", 64],
  ["ic13", 256],
  ["ic14", 512],
];

/** @param {string} svg @param {number} size */
function renderPng(svg, size) {
  const image = new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    font: { loadSystemFonts: false },
  }).render();
  if (image.width !== size || image.height !== size) {
    throw new Error(`Expected ${size}x${size} render, got ${image.width}x${image.height}`);
  }
  return Buffer.from(image.asPng());
}

/** @param {Map<number, Buffer>} pngs */
function buildIco(pngs) {
  const headerSize = 6 + ICO_SIZES.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(ICO_SIZES.length, 4);

  let offset = headerSize;
  /** @type {Buffer[]} */
  const parts = [header];
  ICO_SIZES.forEach((size, index) => {
    const png = pngs.get(size);
    if (!png) throw new Error(`Missing ${size}px icon frame`);
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    parts.push(png);
    offset += png.length;
  });
  return Buffer.concat(parts);
}

/** @param {Map<number, Buffer>} pngs */
function buildIcns(pngs) {
  const chunks = ICNS_CHUNKS.map(([type, size]) => {
    const png = pngs.get(Number(size));
    if (!png) throw new Error(`Missing ${size}px ICNS frame`);
    const header = Buffer.alloc(8);
    header.write(String(type), 0, 4, "ascii");
    header.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([header, png]);
  });
  const total = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write("icns", 0, 4, "ascii");
  header.writeUInt32BE(total, 4);
  return Buffer.concat([header, ...chunks]);
}

const svg = await readFile(sourceFile, "utf8");
/** @type {Map<number, Buffer>} */
const pngs = new Map(PNG_SIZES.map((size) => [size, renderPng(svg, size)]));
await mkdir(pngDir, { recursive: true });
await mkdir(publicDir, { recursive: true });

for (const [size, png] of pngs) {
  await writeFile(path.join(pngDir, `app-icon-${size}.png`), png);
}

const ico = buildIco(pngs);
const icns = buildIcns(pngs);
const icon1024 = /** @type {Buffer} */ (pngs.get(1024));
const icon512 = /** @type {Buffer} */ (pngs.get(512));
const icon32 = /** @type {Buffer} */ (pngs.get(32));
await writeFile(path.join(assetsDir, "icon.png"), icon1024);
await writeFile(path.join(assetsDir, "icon.ico"), ico);
await writeFile(path.join(assetsDir, "icon.icns"), icns);
await copyFile(sourceFile, path.join(assetsDir, "icon.svg"));

await writeFile(path.join(publicDir, "favicon.ico"), ico);
await writeFile(path.join(publicDir, "favicon-32x32.png"), icon32);
await writeFile(path.join(publicDir, "icon.png"), icon512);
await copyFile(sourceFile, path.join(publicDir, "favicon.svg"));

process.stdout.write(
  `brand assets generated: ${PNG_SIZES.length} PNG sizes, ${ICO_SIZES.length}-frame ICO, ${ICNS_CHUNKS.length}-chunk ICNS, renderer favicon/window icons\n`,
);
