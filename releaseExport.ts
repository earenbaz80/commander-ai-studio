/**
 * Exportación de una release local a ZIP.
 *
 * No habla con ningún proveedor: lee la release inmutable que ya está en
 * `.commander/publish` y arma un ZIP con los archivos tal como se sirven, más
 * `checksums.sha256` y `release.json`. El manifiesto deja constancia del commit
 * y de si el árbol estaba sucio en el momento de exportar.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';
import { getPublishStatus, getReleaseForDeploy } from './publisher';

export interface ReleaseExportFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface ReleaseExportManifest {
  version: 1;
  project: { name: string; slug: string };
  release: {
    id: string;
    createdAt: string;
    outputDir: string;
    built: boolean;
    fileCount: number;
    bytes: number;
  };
  /** `null` si el proyecto no está dentro de un repositorio git. */
  commit: string | null;
  /** `null` si no se pudo consultar git; si no, si el árbol tenía cambios. */
  dirty: boolean | null;
  exportedAt: string;
  checksums: { algorithm: 'sha256'; file: 'checksums.sha256' };
}

export interface ReleaseExportResult {
  buffer: Buffer;
  fileName: string;
  manifest: ReleaseExportManifest;
}

const RESERVED_NAMES = new Set(['release.json', 'checksums.sha256']);

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

async function walkFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(abs, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

/**
 * ZIP de una release con sus checksums y `release.json`.
 *
 * Devuelve `null` cuando la release no existe (o no es una release local
 * completa), para que la ruta responda 404 en vez de inventar un archivo.
 */
export async function exportRelease(
  rootInput: string,
  releaseId?: string,
  baseDir?: string
): Promise<ReleaseExportResult | null> {
  const local = await getReleaseForDeploy(rootInput, releaseId, baseDir);
  if (!local) return null;
  const status = await getPublishStatus(rootInput, baseDir);

  const paths = (await walkFiles(local.dir)).sort();
  for (const rel of paths) {
    if (RESERVED_NAMES.has(rel)) {
      throw new Error(`La release contiene ${rel}; no se puede exportar sin pisarlo`);
    }
  }

  const zip = new JSZip();
  const checksums: ReleaseExportFile[] = [];
  let bytes = 0;
  for (const rel of paths) {
    const content = await fsp.readFile(path.join(local.dir, ...rel.split('/')));
    bytes += content.length;
    const sha256 = createHash('sha256').update(content).digest('hex');
    checksums.push({ path: rel, bytes: content.length, sha256 });
    zip.file(rel, content);
  }

  const exportedAt = new Date().toISOString();
  const manifest: ReleaseExportManifest = {
    version: 1,
    project: { name: status.project.name, slug: status.project.slug },
    release: {
      id: local.release.id,
      createdAt: local.release.createdAt,
      outputDir: local.release.outputDir,
      built: local.release.built,
      fileCount: local.release.fileCount,
      bytes: local.release.bytes,
    },
    commit: git(status.project.root, ['rev-parse', 'HEAD']),
    dirty: (() => {
      const porcelain = git(status.project.root, ['status', '--porcelain']);
      return porcelain === null ? null : porcelain.length > 0;
    })(),
    exportedAt,
    checksums: { algorithm: 'sha256', file: 'checksums.sha256' },
  };

  const checksumsText = checksums.map((file) => `${file.sha256}  ${file.path}`).join('\n');
  zip.file('release.json', `${JSON.stringify(manifest, null, 2)}\n`);
  zip.file('checksums.sha256', `${checksumsText}\n`);

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return {
    buffer,
    fileName: `${status.project.slug}-${local.release.id}.zip`,
    manifest,
  };
}
