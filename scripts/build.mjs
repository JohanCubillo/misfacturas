// Arma dist/: el programa (main.mjs, ESM) y el puente de la ventana (preload.cjs, CommonJS por el sandbox).
import { build } from "esbuild";

const comun = { bundle: true, platform: "node", target: "node22", sourcemap: false, logLevel: "info" };
await build({ ...comun, entryPoints: ["src/main/main.ts"], outfile: "dist/main.mjs", format: "esm", packages: "external" });
await build({ ...comun, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", format: "cjs", external: ["electron"] });
