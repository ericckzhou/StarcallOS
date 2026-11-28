// Smoke-tests the standalone starcall-mcp.js the way a user runs it: copied
// into an empty folder with no StarcallOS checkout or node_modules beside it,
// started with plain `node`, and driven over MCP stdio.
//
// Usage: node packages/mcp-server/scripts/smoke-bundle.mjs <starcall-mcp.js> [--db <real.db>]
//
// Without --db it builds a fresh database through services (the same
// migrations the app runs), then checks: the reported version, tool calls,
// and that every incompatible database is refused with a clear message, at
// startup and on a live call. With --db it opens that database read-only
// (e.g. one made by the released .exe) and runs only the read checks; the
// file is never modified.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import services from '@starcall/services';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const args = process.argv.slice(2);
const bundleArg = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--db');
const realDb = args.includes('--db') ? path.resolve(args[args.indexOf('--db') + 1]) : null;
if (!bundleArg) throw new Error('usage: smoke-bundle.mjs <starcall-mcp.js> [--db <path>]');
const expectedVersion = JSON.parse(fs.readFileSync(path.join(repo, 'apps/desktop/package.json'), 'utf8')).version;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'starcall-mcp-smoke-'));
const iso = path.join(tmp, 'download');
fs.mkdirSync(iso);
const bundle = path.join(iso, 'starcall-mcp.js');
fs.copyFileSync(path.resolve(bundleArg), bundle);
assert.deepEqual(fs.readdirSync(iso), ['starcall-mcp.js'], 'the bundle folder must hold nothing else');

let passed = 0;
const ok = (msg) => { passed++; console.log(`  ok  ${msg}`); };

// Run the bundle to completion (startup failures, --version).
function run(...argv) {
  const r = spawnSync(process.execPath, ['--no-warnings', bundle, ...argv], { cwd: iso, encoding: 'utf8', timeout: 30_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function connect(dbPath) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--no-warnings', bundle, '--db', dbPath, '--no-embeddings', '--log', 'off'],
    cwd: iso,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'smoke', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

const text = (res) => res.content.map(c => c.text).join('\n');

function seed(dbPath) {
  const db = services.openDb(dbPath);
  const src = services.createSource(db, { filename: 'notes.pdf', file_path: 'C:/x/notes.pdf', title: 'Smoke Notes' });
  let order = 0;
  const blk = (t, page, hint = 'body') => ({
    text: t, page, readingOrder: order++, hint, hintConfidence: 2,
    signals: { fontSizeRatio: 1, yGapAbove: 0, xColumnIndex: 0, isIsolatedLine: false, isAllCaps: false, isBold: false },
  });
  services.syncSourceChunks(db, src.id, services.chunkBlocks([
    blk('Entropy', 3, 'heading'),
    blk('Entropy measures the uncertainty of a random variable: the expected surprise of its outcomes.', 3),
  ]).chunks);
  db.close();
}

// Edit a database copy behind the app's back to fake a version mismatch.
function tamper(from, to, sql) {
  fs.copyFileSync(from, to);
  const db = new DatabaseSync(to);
  db.exec(sql);
  db.close();
  return to;
}

try {
  const v = run('--version');
  assert.equal(v.code, 0, v.err);
  assert.equal(v.out.trim(), expectedVersion);
  ok(`--version reports ${expectedVersion}`);

  if (realDb) {
    const before = fs.statSync(realDb).mtimeMs;
    const client = await connect(realDb);
    assert.equal(client.getServerVersion()?.version, expectedVersion);
    const tools = (await client.listTools()).tools.map(t => t.name);
    assert.ok(tools.includes('search_passages') && tools.includes('list_sources'), tools.join(','));
    const sources = await client.callTool({ name: 'list_sources', arguments: {} });
    assert.ok(!sources.isError, text(sources));
    const n = JSON.parse(text(sources)).sources.length;
    const hits = await client.callTool({ name: 'search_passages', arguments: { query: 'definition', limit: 3 } });
    assert.ok(!hits.isError, text(hits));
    await client.close();
    assert.equal(fs.statSync(realDb).mtimeMs, before, 'the real database file must not change');
    ok(`real database: schema accepted, ${n} source(s) listed, search ran, file unchanged`);
  } else {
    const dbPath = path.join(tmp, 'stellaria.db');
    seed(dbPath);

    const client = await connect(dbPath);
    assert.equal(client.getServerVersion()?.version, expectedVersion);
    ok('MCP initialize reports the release version');
    const tools = (await client.listTools()).tools.map(t => t.name);
    assert.ok(tools.includes('search_passages') && tools.includes('list_sources'), tools.join(','));
    ok(`tools listed (${tools.join(', ')})`);
    const sources = await client.callTool({ name: 'list_sources', arguments: {} });
    assert.match(text(sources), /Smoke Notes/);
    const hits = await client.callTool({ name: 'search_passages', arguments: { query: 'entropy uncertainty' } });
    assert.ok(!hits.isError, text(hits));
    assert.match(text(hits), /expected surprise/);
    ok('list_sources and search_passages return the seeded passage');

    // The app upgrades the database while the server runs: the next call is refused.
    const live = new DatabaseSync(dbPath);
    live.exec(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`);
    const refused = await client.callTool({ name: 'list_sources', arguments: {} });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /newer version/);
    live.exec(`DELETE FROM _migrations WHERE name = '9999_future.sql'`);
    live.close();
    await client.close();
    ok('a live call after a newer app upgrades the database is refused');

    const cases = [
      ['database behind the server (app not opened since upgrade)',
        tamper(dbPath, path.join(tmp, 'behind.db'), `DELETE FROM _migrations WHERE id = (SELECT MAX(id) FROM _migrations)`),
        /migration\(s\) behind.*Open StarcallOS once/s],
      ['database ahead of the server (newer app)',
        tamper(dbPath, path.join(tmp, 'ahead.db'), `INSERT INTO _migrations (name) VALUES ('9999_future.sql')`),
        /newer version.*Update the MCP server/s],
      ['not a StarcallOS database',
        (() => { const p = path.join(tmp, 'other.db'); const d = new DatabaseSync(p); d.exec('CREATE TABLE t (x)'); d.close(); return p; })(),
        /not a StarcallOS database/],
      ['missing database', path.join(tmp, 'missing.db'), /database not found/],
    ];
    for (const [label, db, expected] of cases) {
      const r = run('--db', db, '--no-embeddings', '--log', 'off');
      assert.equal(r.code, 1, `${label}: expected exit 1, got ${r.code}\n${r.err}`);
      assert.match(r.err, expected, label);
      ok(`refused at startup: ${label}`);
    }
  }
  console.log(`smoke-bundle: ${passed} checks passed`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
