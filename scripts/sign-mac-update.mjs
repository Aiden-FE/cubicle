import { createPublicKey } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { signMacUpdate } from "../src/main/mac-update-signature.mjs";

const [version, archive, packagedKey] = process.argv.slice(2);
const privateKey = process.env.CUBICLE_MAC_UPDATE_PRIVATE_KEY;
if (!version || !archive || !packagedKey || !privateKey) {
  throw new Error("Provide version, ZIP, embedded public-key path, and CUBICLE_MAC_UPDATE_PRIVATE_KEY.");
}
const expected = createPublicKey(await readFile(packagedKey)).export({ type: "spki", format: "der" });
const actual = createPublicKey(privateKey).export({ type: "spki", format: "der" });
if (!actual.equals(expected)) throw new Error("The signing key does not match the embedded macOS update public key.");
await writeFile(`${archive}.sig`, await signMacUpdate(version, archive, privateKey));
