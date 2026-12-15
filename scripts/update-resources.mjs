import { execFileSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @param {import('electron-builder').AfterPackContext} context */
export default async function afterPack(context) {
  if (context.electronPlatformName === "win32") {
    if (process.platform !== "win32") throw new Error("Build the Windows updater on a Windows host.");
    const framework = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    const output = path.join(context.appOutDir, "resources", "cubicle-update.exe");
    execFileSync(path.join(framework, "csc.exe"), ["/nologo", "/target:winexe", "/platform:x64", "/optimize+", `/out:${output}`,
      fileURLToPath(new URL("./WindowsUpdate.cs", import.meta.url))]);
    return;
  }
  if (context.electronPlatformName !== "darwin") return;
  const app = `${context.packager.appInfo.productFilename}.app`;
  const resources = path.join(context.appOutDir, app, "Contents", "Resources");
  execFileSync("/usr/bin/xcrun", ["clang", "-arch", "x86_64", "-mmacosx-version-min=13.0",
    fileURLToPath(new URL("./swap-bundles.c", import.meta.url)), "-o", path.join(resources, "swap-bundles")]);
  const publicKey = process.env.CUBICLE_MAC_UPDATE_PUBLIC_KEY;
  if (!publicKey) return;
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "rsa") throw new Error("The macOS update public key must be RSA.");
  await writeFile(path.join(resources, "mac-update-public.pem"), key.export({ type: "spki", format: "pem" }));
}
