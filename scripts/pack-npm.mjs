#!/usr/bin/env node
/**
 * Builds a self-contained, publishable npm tarball for `npx pocket-deck`.
 * Bundles compiled daemon JS (`dist/`) + built PWA (`web-dist/`) with zero
 * workspace dependencies and zero native `node-gyp` addons.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAEMON_DIR = path.join(ROOT_DIR, 'packages/daemon');
const DAEMON_DIST = path.join(DAEMON_DIR, 'dist');
const WEB_DIST = path.join(ROOT_DIR, 'apps/web/dist');
const OUT_DIR = path.join(ROOT_DIR, 'dist-npm');
const STAGE_DIR = path.join(OUT_DIR, 'package');

function assertBuilt() {
  if (!fs.existsSync(path.join(DAEMON_DIST, 'cli.js'))) {
    throw new Error('Missing packages/daemon/dist/cli.js — run `pnpm build` first.');
  }
  if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    throw new Error('Missing apps/web/dist/index.html — run `pnpm build` first.');
  }
}

function copyFilteredDir(srcDir, dstDir, options = {}) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (options.excludeNames?.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, dstPath, options);
    } else {
      if (options.excludeSuffixes?.some((s) => entry.name.endsWith(s))) continue;
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function main() {
  assertBuilt();

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const daemonPkg = JSON.parse(fs.readFileSync(path.join(DAEMON_DIR, 'package.json'), 'utf8'));

  const runtimeDeps = {};
  for (const [name, spec] of Object.entries(daemonPkg.dependencies ?? {})) {
    if (String(spec).startsWith('workspace:')) continue;
    runtimeDeps[name] = spec;
  }

  const pkgName = process.env.POCKET_DECK_NPM_NAME?.trim() || 'pocket-deck';
  const version = String(daemonPkg.version || rootPkg.version || '0.3.1');

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  copyFilteredDir(DAEMON_DIST, path.join(STAGE_DIR, 'dist'), {
    excludeNames: new Set(['__tests__']),
    excludeSuffixes: ['.map', '.d.ts'],
  });
  copyFilteredDir(WEB_DIST, path.join(STAGE_DIR, 'web-dist'));

  fs.chmodSync(path.join(STAGE_DIR, 'dist/cli.js'), 0o755);
  fs.copyFileSync(path.join(ROOT_DIR, 'README.md'), path.join(STAGE_DIR, 'README.md'));
  fs.copyFileSync(path.join(ROOT_DIR, 'LICENSE'), path.join(STAGE_DIR, 'LICENSE'));

  const publishManifest = {
    name: pkgName,
    version,
    description:
      rootPkg.description ||
      'A simple, self-hosted, Zero-GMS & Zero-ACP pocket remote for Claude Code, Codex, and AGY.',
    license: rootPkg.license || 'MIT',
    type: 'module',
    bin: {
      'pocket-deck': './dist/cli.js',
    },
    files: ['dist', 'web-dist', 'README.md', 'LICENSE'],
    engines: rootPkg.engines || { node: '>=20.0.0' },
    dependencies: runtimeDeps,
    keywords: [
      'ai-agents',
      'claude-code',
      'codex',
      'pwa',
      'mobile',
      'terminal',
      'self-hosted',
      'zero-gms',
      'zero-acp',
      'remote-control',
    ],
    homepage: 'https://github.com/1-pluto1/pocket-deck#readme',
    repository: {
      type: 'git',
      url: 'git+https://github.com/1-pluto1/pocket-deck.git',
    },
    bugs: {
      url: 'https://github.com/1-pluto1/pocket-deck/issues',
    },
  };

  fs.writeFileSync(
    path.join(STAGE_DIR, 'package.json'),
    `${JSON.stringify(publishManifest, null, 2)}\n`,
    'utf8',
  );

  const packOut = execFileSync('npm', ['pack', '--pack-destination', OUT_DIR], {
    cwd: STAGE_DIR,
    encoding: 'utf8',
  }).trim();
  const tarballName = packOut.split('\n').pop()?.trim();
  if (!tarballName) {
    throw new Error('npm pack did not output a tarball filename.');
  }
  const tarballPath = path.join(OUT_DIR, tarballName);
  const stableTarballPath = path.join(OUT_DIR, 'pocket-deck-cli.tgz');
  fs.copyFileSync(tarballPath, stableTarballPath);

  const sizeKb = (fs.statSync(tarballPath).size / 1024).toFixed(1);
  console.log(`[pack-npm] Built self-contained CLI package: ${tarballPath} (${sizeKb} KB)`);
  console.log(`[pack-npm] Stable release alias:             ${stableTarballPath}`);
  console.log(`[pack-npm] Test locally: npx --yes ${tarballPath} doctor`);
}

main();
