import { build, context } from "esbuild";
import { copyFile, mkdir, rm } from "fs/promises";
import { resolve } from "path";

const distDir = resolve(process.cwd(), "dist");
const assetDir = resolve(process.cwd(), "src/assets");
const distAssetDir = resolve(distDir, "assets");
const assetFiles = ["16.png", "32.png", "48.png", "128.png"];
const watch = process.argv.includes("--watch");

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const buildOptions = {
  entryPoints: ["src/contentScript.ts"],
  outdir: "dist",
  bundle: true,
  format: "iife",
  target: ["chrome114"],
  sourcemap: true,
  logLevel: "info"
};

if (watch) {
  const ctx = await context(buildOptions);
  await ctx.watch();
  console.log("Watching for changes...");
} else {
  await build(buildOptions);
}

await copyFile("src/manifest.json", "dist/manifest.json");
await mkdir(distAssetDir, { recursive: true });
await Promise.all(
  assetFiles.map((file) =>
    copyFile(resolve(assetDir, file), resolve(distAssetDir, file))
  )
);
