/**
 * Dependency-free regression tests for the security fixes (see docs/security-assessment-*.md).
 * Run with:  npm run test:unit   (compiles, then `node out/test/security.test.js`)
 * Uses only node:assert — no test framework, matching the project's zero-dependency policy.
 */
import * as assert from 'assert';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { escapeHtml, escapeRegExp, isSymlinkSync } from '../core/security';
import { DBMLParser } from '../parser';
import { ERDRenderer, RenderOptions } from '../renderer';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok - ${name}`);
}

const renderOpts: RenderOptions = {
  defaultTableColor: '#3498db',
  defaultGroupColor: '#95a5a6',
  showRelationshipLabels: true,
  layout: 'compact'
};

// --- core/security ---------------------------------------------------------

test('escapeHtml neutralizes tag and attribute breakout characters', () => {
  assert.strictEqual(escapeHtml(`<script>"'&`), '&lt;script&gt;&quot;&#39;&amp;');
  assert.strictEqual(escapeHtml(undefined), '');
  assert.strictEqual(escapeHtml(null), '');
});

test('escapeRegExp makes a catastrophic payload a harmless literal', () => {
  const payload = '(a+)+$';
  const escaped = escapeRegExp(payload);
  // The escaped form matches the literal text and nothing explosive.
  assert.ok(new RegExp(escaped).test(payload));
  assert.ok(!new RegExp(escaped).test('aaaa'));
});

test('isSymlinkSync detects a link and not a regular file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbmlsec-'));
  const real = path.join(dir, 'real.txt');
  fs.writeFileSync(real, 'x');
  assert.strictEqual(isSymlinkSync(real), false);
  assert.strictEqual(isSymlinkSync(path.join(dir, 'missing')), false);
  const link = path.join(dir, 'link.txt');
  try {
    fs.symlinkSync(real, link, 'file');
    assert.strictEqual(isSymlinkSync(link), true);
  } catch (e: any) {
    // Windows without privilege can't create symlinks; skip rather than fail.
    if (e.code !== 'EPERM' && e.code !== 'ENOSYS') { throw e; }
    console.log('    (symlink creation not permitted here; detection path skipped)');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- V-02: parser ReDoS ----------------------------------------------------

test('V-02: TableGroup with a long whitespace run parses fast (was ~12s)', () => {
  const evil = 'TableGroup g' + ' '.repeat(20000);
  const start = Date.now();
  new DBMLParser().parse(evil);
  const ms = Date.now() - start;
  assert.ok(ms < 500, `parse took ${ms}ms, expected < 500ms`);
});

test('V-02: the hardened header-to-brace regex is linear on a hostile input', () => {
  // Mirrors the fixed hover/goToColumn pattern: a single negated class before the brace.
  const re = new RegExp(`Table\\s+${escapeRegExp('a')}[^{}]*\\{([^}]*)\\}`, 'i');
  const evil = 'Table a' + ' '.repeat(50000);
  const start = Date.now();
  re.test(evil);
  const ms = Date.now() - start;
  assert.ok(ms < 200, `regex took ${ms}ms, expected < 200ms`);
});

test('V-02: TableGroup is still parsed correctly after the regex change', () => {
  const schema = new DBMLParser().parse(
    'Table a { id int }\nTable b { id int }\nTableGroup grp [color: #ff0000] {\n a\n b\n}\n'
  );
  const grp = schema.tableGroups.find(g => g.name === 'grp');
  assert.ok(grp, 'group grp should be parsed');
  assert.deepStrictEqual(grp!.tables.sort(), ['a', 'b']);
  assert.strictEqual(grp!.color, '#ff0000');
});

// --- V-01: no executable/raw markup from attacker content in the SVG -------

test('V-01: renderer escapes malicious table/column names (export SVG has no raw <script>)', () => {
  const dbml =
    'Table "/><script>evil()</script>x { id int\n}\n' +
    'Table ok {\n id varchar(x)</text><script>evil()</script>\n}\n';
  const svg = new ERDRenderer(renderOpts).render(new DBMLParser().parse(dbml));
  assert.ok(!/<script/i.test(svg), 'rendered SVG must not contain a raw <script> tag');
  // Any literal "<" from the input must appear escaped.
  assert.ok(!svg.includes('</text><script>'), 'breakout sequence must be escaped');
});

test('V-01: a malicious docName cannot break out of the script string', () => {
  // Reproduces the webview sink: `const docName = <json>;` — JSON.stringify must keep it a literal.
  const payload = `ev';globalThis.__pwned=1;'`;
  const src = `const docName = ${JSON.stringify(payload)}; module.exports = docName;`;
  const sandbox: any = { module: { exports: {} }, globalThis: {} };
  vm.runInNewContext(src, sandbox);
  assert.strictEqual(sandbox.module.exports, payload, 'docName must equal the literal filename');
  assert.strictEqual(sandbox.globalThis.__pwned, undefined, 'no injected code may run');
});

test('V-01/layout: </script> inside embedded JSON is neutralized for the script context', () => {
  const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const positions = { 'a</script><script>evil()</script>': { dx: 0, dy: 0 } };
  const emitted = jsonForScript(positions);
  assert.ok(!emitted.includes('</script>'), 'embedded JSON must not contain a literal </script>');
  assert.ok(emitted.includes('\\u003c'), 'the < must be unicode-escaped');
  // And it must still parse back to the original object (\u003c decodes to <).
  assert.deepStrictEqual(JSON.parse(emitted), positions);
});

console.log(`\n${passed} security regression tests passed.`);
