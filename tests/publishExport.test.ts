import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { createRelease } from '../publisher.js';
import { exportRelease } from '../releaseExport.js';

/**
 * El ZIP debe poder verificarse sin Commander: checksums.sha256 cubre los
 * archivos servidos y release.json deja commit, dirty y fecha del export.
 */
test('exporta la release a ZIP con checksums y release.json', async () => {
  const base = fs.mkdtempSync(path.join(process.cwd(), 'tests', 'tmp', 'export-'));
  const project = path.join(base, 'proyecto');
  const publishDir = path.join(base, 'publish');
  try {
    fs.mkdirSync(path.join(project, 'dist', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<!doctype html><h1>hola</h1>', 'utf8');
    fs.writeFileSync(path.join(project, 'dist', 'assets', 'app.js'), 'console.log(1)', 'utf8');

    const created = await createRelease(project, { outputDir: 'dist' }, publishDir);
    const exported = await exportRelease(project, created.release.id, publishDir);
    assert.ok(exported, 'la release recién creada debe exportarse');
    assert.match(exported.fileName, new RegExp(`${created.release.id}\\.zip$`));

    const zip = await JSZip.loadAsync(exported.buffer);
    const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir).sort();
    assert.deepEqual(names, [
      'assets/app.js',
      'checksums.sha256',
      'index.html',
      'release.json',
    ]);
    assert.equal(await zip.file('index.html')!.async('string'), '<!doctype html><h1>hola</h1>');
    assert.equal(await zip.file('assets/app.js')!.async('string'), 'console.log(1)');

    const manifest = JSON.parse(await zip.file('release.json')!.async('string'));
    assert.equal(manifest.version, 1);
    assert.equal(manifest.release.id, created.release.id);
    assert.equal(manifest.release.createdAt, created.release.createdAt);
    assert.equal(manifest.release.fileCount, 2);
    assert.match(manifest.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.match(manifest.commit, /^[0-9a-f]{40}$/, 'el proyecto vive dentro del repo');
    assert.equal(typeof manifest.dirty, 'boolean');
    assert.deepEqual(manifest.checksums, { algorithm: 'sha256', file: 'checksums.sha256' });

    const lines = (await zip.file('checksums.sha256')!.async('string')).trim().split('\n');
    assert.equal(lines.length, 2);
    for (const line of lines) {
      const [hash, file] = line.split(/\s{2}/);
      const content = await zip.file(file)!.async('nodebuffer');
      assert.equal(hash, createHash('sha256').update(content).digest('hex'), `checksum de ${file}`);
    }

    assert.equal(await exportRelease(project, 'no-existe', publishDir), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

function gitIn(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();
}

/**
 * La release vive en `.commander/publish`, fuera del proyecto. Si el export
 * consultara git desde ahí, el commit sería el del repo del servidor (o
 * ninguno); tiene que mirar la raíz del proyecto publicado.
 */
test('lee commit y dirty de la raíz del proyecto, no de la carpeta de publicación', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-export-outside-'));
  const project = path.join(base, 'proyecto');
  const publishDir = path.join(base, 'publish');
  try {
    fs.mkdirSync(path.join(project, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<h1>fuera</h1>', 'utf8');
    gitIn(project, ['init']);
    gitIn(project, ['config', 'user.name', 'Prueba']);
    gitIn(project, ['config', 'user.email', 'prueba@example.com']);
    gitIn(project, ['config', 'core.autocrlf', 'false']);
    gitIn(project, ['add', '.']);
    gitIn(project, ['commit', '-m', 'inicial']);
    const head = gitIn(project, ['rev-parse', 'HEAD']);
    assert.equal(gitIn(project, ['status', '--porcelain']), '', 'el repo de prueba arranca limpio');

    const created = await createRelease(project, { outputDir: 'dist' }, publishDir);
    const clean = await exportRelease(project, created.release.id, publishDir);
    assert.ok(clean);
    const cleanManifest = JSON.parse(
      await (await JSZip.loadAsync(clean.buffer)).file('release.json')!.async('string')
    );
    assert.equal(cleanManifest.commit, head, 'el commit es el del proyecto, no el del servidor');
    assert.equal(cleanManifest.dirty, false);

    fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<h1>editado</h1>', 'utf8');
    const dirty = await exportRelease(project, created.release.id, publishDir);
    assert.ok(dirty);
    const dirtyManifest = JSON.parse(
      await (await JSZip.loadAsync(dirty.buffer)).file('release.json')!.async('string')
    );
    assert.equal(dirtyManifest.commit, head);
    assert.equal(dirtyManifest.dirty, true, 'un cambio en el proyecto marca dirty');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
