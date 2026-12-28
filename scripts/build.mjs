// Builds ESM, CommonJS and declaration output with the TypeScript compiler only.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");

rmSync(join(root, "dist"), { recursive: true, force: true });

const run = (args) => execFileSync(process.execPath, [tsc, "-p", "tsconfig.json", ...args], { cwd: root, stdio: "inherit" });

run(["--module", "NodeNext", "--moduleResolution", "NodeNext", "--outDir", "dist/esm", "--declaration", "--declarationDir", "dist/types"]);
run(["--module", "CommonJS", "--moduleResolution", "Node10", "--verbatimModuleSyntax", "false", "--outDir", "dist/cjs", "--declaration", "--declarationDir", "dist/types-cjs"]);

mkdirSync(join(root, "dist", "cjs"), { recursive: true });
writeFileSync(join(root, "dist", "cjs", "package.json"), JSON.stringify({ type: "commonjs" }) + "\n");
mkdirSync(join(root, "dist", "types-cjs"), { recursive: true });
writeFileSync(join(root, "dist", "types-cjs", "package.json"), JSON.stringify({ type: "commonjs" }) + "\n");
