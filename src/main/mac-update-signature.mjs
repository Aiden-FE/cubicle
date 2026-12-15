import { createSign, createVerify } from "node:crypto";
import { createReadStream } from "node:fs";

/** @param {string} version @param {string} archive @param {string} privateKey */
export async function signMacUpdate(version, archive, privateKey) {
  return (await archiveDigest(createSign("RSA-SHA512"), version, archive)).sign(privateKey);
}

/** @param {string} version @param {string} archive @param {string} publicKey @param {Buffer} signature */
export async function verifyMacUpdate(version, archive, publicKey, signature) {
  return (await archiveDigest(createVerify("RSA-SHA512"), version, archive)).verify(publicKey, signature);
}

/** @template {import('node:crypto').Sign | import('node:crypto').Verify} T
 * @param {T} digest @param {string} version @param {string} archive */
async function archiveDigest(digest, version, archive) {
  digest.update(`Cubicle macOS x64 update ${version}\n`);
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  return digest;
}
