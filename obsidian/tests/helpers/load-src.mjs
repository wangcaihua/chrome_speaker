import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module, { createRequire } from 'node:module';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OBSIDIAN_ROOT = path.resolve(__dirname, '../..');
const SRC_DIR = path.join(OBSIDIAN_ROOT, 'src');
const DIST_DIR = path.join(OBSIDIAN_ROOT, '.test-dist');
const require = createRequire(import.meta.url);

function listSrcTsFiles() {
  return fs
    .readdirSync(SRC_DIR)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => path.join(SRC_DIR, f));
}

function isDistUpToDate(tsFiles) {
  if (!fs.existsSync(path.join(DIST_DIR, 'package.json'))) return false;
  for (const srcPath of tsFiles) {
    const outPath = path.join(DIST_DIR, path.basename(srcPath, '.ts') + '.js');
    if (!fs.existsSync(outPath)) return false;
    const srcStat = fs.statSync(srcPath);
    const outStat = fs.statSync(outPath);
    if (outStat.mtimeMs < srcStat.mtimeMs) return false;
  }
  return true;
}

/**
 * Compile all obsidian/src/*.ts files 1-to-1 into obsidian/.test-dist/*.js (CJS + sourcemaps)
 * so Node's native --experimental-test-coverage accurately instruments each source module.
 */
export function compileSrcToTestDist({ force = false } = {}) {
  const tsFiles = listSrcTsFiles();
  if (!force && isDistUpToDate(tsFiles)) {
    return DIST_DIR;
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });
  esbuild.buildSync({
    entryPoints: tsFiles,
    outdir: DIST_DIR,
    bundle: false,
    format: 'cjs',
    platform: 'node',
    target: 'es2020',
    sourcemap: true
  });
  // Strip esbuild's unreachable `0 && (module.exports = { ... });` CJS export annotation block
  // so V8 coverage does not report false-negative uncovered lines on re-export modules.
  const cjsAnnotationRe =
    /\/\/ Annotate the CommonJS export names for ESM import in node:\r?\n0 && \(module\.exports = \{[\s\S]*?\}\);\r?\n?/;
  for (const srcPath of tsFiles) {
    const outPath = path.join(DIST_DIR, path.basename(srcPath, '.ts') + '.js');
    if (!fs.existsSync(outPath)) continue;
    const raw = fs.readFileSync(outPath, 'utf8');
    const stripped = raw.replace(cjsAnnotationRe, '');
    if (stripped !== raw) {
      fs.writeFileSync(outPath, stripped, 'utf8');
    }
  }
  const pkgPath = path.join(DIST_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, '{"type":"commonjs"}\n', 'utf8');
  }
  return DIST_DIR;
}

/**
 * Load a compiled obsidian/src/<name>.ts module from obsidian/.test-dist/<name>.js.
 * Optional `mocks` maps module specifiers (e.g. 'obsidian', 'ws', 'node:https') to stub exports.
 */
export function loadSrcModule(moduleName, { mocks = null, fresh = false } = {}) {
  compileSrcToTestDist();
  const normalized = moduleName
    .replace(/^\.\.?\/(?:src\/)?/, '')
    .replace(/\.(?:ts|js|cjs)$/, '');
  const targetPath = path.join(DIST_DIR, `${normalized}.js`);

  if (fresh || mocks) {
    delete require.cache[targetPath];
  }

  if (!mocks) {
    return require(targetPath);
  }

  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    return require(targetPath);
  } finally {
    Module._load = origLoad;
  }
}

if (process.argv.includes('--build')) {
  compileSrcToTestDist({ force: true });
}
