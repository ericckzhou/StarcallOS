// Builds the standalone MCP server: one starcall-mcp.js that runs with plain
// `node` (22.13+) from any folder, with no StarcallOS checkout beside it.
//
// Usage (after `pnpm -C packages/services build`):
//   node packages/mcp-server/scripts/bundle.mjs [--out <file>]
//
// The services code and npm dependencies are bundled in. Node built-ins,
// node:sqlite included, stay external. Two values are baked in so the file
// needs nothing from the repo at runtime:
//   __STARCALL_VERSION__     apps/desktop/package.json version (the release)
//   __STARCALL_MIGRATIONS__  the migration file names the schema check expects

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const repo = path.resolve(pkgDir, '../..');

const outArg = process.argv.indexOf('--out');
const outfile = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(pkgDir, 'dist-bundle', 'starcall-mcp.js');

const version = JSON.parse(fs.readFileSync(path.join(repo, 'apps/desktop/package.json'), 'utf8')).version;
const migrations = fs.readdirSync(path.join(repo, 'packages/services/migrations'))
  .filter(f => f.endsWith('.sql'))
  .sort();
if (!version || migrations.length === 0) throw new Error('bundle: missing app version or migrations');

const result = await build({
  entryPoints: [path.join(pkgDir, 'src/index.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node22.13',
  format: 'cjs',
  // Keep the entry's #!/usr/bin/env node; drop source maps (nothing to map to
  // on a user's machine) and keep third-party license comments.
  legalComments: 'eof',
  logLevel: 'warning',
  metafile: true,
  define: {
    __STARCALL_VERSION__: JSON.stringify(version),
    __STARCALL_MIGRATIONS__: JSON.stringify(migrations),
  },
});

const bytes = fs.statSync(outfile).size;
const inputs = Object.keys(result.metafile.inputs).length;
console.log(`bundle: ${path.relative(repo, outfile)} (${(bytes / 1024 / 1024).toFixed(2)} MB, ${inputs} inputs, ` +
  `StarcallOS ${version}, ${migrations.length} migrations)`);
