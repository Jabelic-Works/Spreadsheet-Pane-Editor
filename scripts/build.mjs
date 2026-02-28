import { build, context } from "esbuild";
import { copyFile, mkdir, rm } from "fs/promises";
import { resolve } from "path";

const distDir = resolve(process.cwd(), "dist");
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
