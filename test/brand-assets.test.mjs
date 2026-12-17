import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (/** @type {string} */ relative) => readFileSync(path.join(root, relative));

/** @param {Buffer} buffer */
function pngSize(buffer) {
  assert.ok(buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "PNG signature");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** @param {Buffer} buffer */
function parseIco(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0);
  assert.equal(buffer.readUInt16LE(2), 1);
  const count = buffer.readUInt16LE(4);
  const frames = [];
  for (let index = 0; index < count; index += 1) {
    const offset = 6 + index * 16;
    const width = buffer.readUInt8(offset) || 256;
    const height = buffer.readUInt8(offset + 1) || 256;
    const bytes = buffer.readUInt32LE(offset + 8);
    const dataOffset = buffer.readUInt32LE(offset + 12);
    const size = pngSize(buffer.subarray(dataOffset, dataOffset + bytes));
    assert.deepEqual(size, { width, height });
    frames.push(size);
  }
  return frames;
}

/** @param {Buffer} buffer */
function parseIcns(buffer) {
  assert.equal(buffer.subarray(0, 4).toString("ascii"), "icns");
  assert.equal(buffer.readUInt32BE(4), buffer.length);
  /** @type {{ type: string, width: number, height: number }[]} */
  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    const length = buffer.readUInt32BE(offset + 4);
    assert.ok(length > 8, `${type} has payload`);
    const size = pngSize(buffer.subarray(offset + 8, offset + length));
    chunks.push({ type, ...size });
    offset += length;
  }
  assert.equal(offset, buffer.length);
  return chunks;
}

test("approved Open Bay masters cover primary, reverse, mono, stacked, wordmark and app icon", () => {
  const files = [
    "cubicle-logo-horizontal.svg",
    "cubicle-logo-horizontal-reversed.svg",
    "cubicle-logo-horizontal-mono.svg",
    "cubicle-logo-stacked.svg",
    "cubicle-wordmark.svg",
    "cubicle-mark.svg",
    "cubicle-mark-reversed.svg",
    "cubicle-mark-mono.svg",
    "cubicle-app-icon.svg",
  ];
  for (const file of files) {
    const svg = read(`branding/svg/${file}`).toString("utf8");
    assert.match(svg, /<svg[^>]+viewBox="0 0 \d+ \d+"/, `${file} has a viewBox`);
    assert.ok(svg.trimEnd().endsWith("</svg>"), `${file} is complete`);
    const image = new Resvg(svg).render();
    assert.ok(image.width > 0 && image.height > 0, `${file} renders`);
  }
  assert.ok(existsSync(path.join(root, "docs/brand/proposals/open-bay-v1/cubicle-logo.svg")), "approved proposal remains archived");
});

test("generated PNG app icons are square at every export size", () => {
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    const icon = pngSize(read(`branding/assets/png/app-icon-${size}.png`));
    assert.deepEqual(icon, { width: size, height: size });
  }
  assert.deepEqual(pngSize(read("branding/assets/icon.png")), { width: 1024, height: 1024 });
});

test("Windows ICO contains seven valid PNG frames up to 256px", () => {
  const frames = parseIco(read("branding/assets/icon.ico"));
  assert.deepEqual(frames.map(({ width }) => width), [16, 24, 32, 48, 64, 128, 256]);
  for (const frame of frames) assert.equal(frame.width, frame.height);
});

test("macOS ICNS contains all standard PNG chunks and matches their declared sizes", () => {
  /** @type {Record<string, number>} */
  const expected = {
    icp4: 16,
    icp5: 32,
    icp6: 64,
    ic07: 128,
    ic08: 256,
    ic09: 512,
    ic10: 1024,
    ic11: 32,
    ic12: 64,
    ic13: 256,
    ic14: 512,
  };
  const chunks = parseIcns(read("branding/assets/icon.icns"));
  assert.deepEqual(chunks.map(({ type }) => type), Object.keys(expected));
  for (const chunk of chunks) {
    assert.equal(chunk.width, expected[chunk.type]);
    assert.equal(chunk.height, expected[chunk.type]);
  }
});

test("renderer icons and electron-builder resources stay synchronized", () => {
  assert.ok(read("branding/assets/icon.ico").equals(read("renderer/public/favicon.ico")));
  assert.ok(read("branding/svg/cubicle-app-icon.svg").equals(read("renderer/public/favicon.svg")));
  assert.ok(read("branding/assets/png/app-icon-32.png").equals(read("renderer/public/favicon-32x32.png")));
  assert.ok(read("branding/assets/png/app-icon-512.png").equals(read("renderer/public/icon.png")));
  const builder = read("electron-builder.yml").toString("utf8");
  assert.match(builder, /buildResources:\s*branding\/assets/);
  assert.match(builder, /win:[\s\S]*?icon:\s*icon\.ico/);
  assert.match(builder, /mac:[\s\S]*?icon:\s*icon\.icns/);
});
