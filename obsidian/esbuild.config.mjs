import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { builtinModules } from 'node:module';

const prod = process.argv[2] === 'production';
const outDir = process.env.OBSIDIAN_PLUGIN_DIR || '';

function syncToVault() {
  if (!outDir) return;
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of ['main.js', 'manifest.json', 'styles.css']) {
    const src = path.resolve(file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(outDir, file));
    }
  }
  console.log(`[obsidian-reader] Synced plugin artifacts to ${outDir}`);
}

const syncPlugin = {
  name: 'sync-to-vault',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length === 0) {
        syncToVault();
      }
    });
  }
};

const nodeBuiltins = [
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`)
];

const context = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian',
    'electron',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr',
    'bufferutil',
    'utf-8-validate',
    ...nodeBuiltins
  ],
  format: 'cjs',
  target: 'es2020',
  platform: 'node',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  plugins: [syncPlugin]
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
