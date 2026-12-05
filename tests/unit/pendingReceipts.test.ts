import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  localDate,
  receiptFileName,
  renderDraftReceipt,
  writeDraftReceipt,
  type ReceiptDraft,
} from '../../scripts/pendingReceipts';

/**
 * `verify:pending` deja un borrador de recibo por cada check en verde. Lo que
 * no puede pasar es que un borrador pise el recibo definitivo (o el de otra
 * corrida del mismo día) ni que se escriba fuera de `docs/parity/receipts/`.
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-draft-'));

function draft(overrides: Partial<ReceiptDraft> = {}): ReceiptDraft {
  return {
    phase: 'PL1',
    checkId: 'pl1-preview',
    prefix: 'PL1-VERCEL-PREVIEW',
    title: 'PL1 · Preview en Vercel',
    criterion: 'Una app Vite de ejemplo se publica en preview.',
    summary: 'el preview carga HTML, CSS y JS con sus content types',
    details: ['posts 1', 'expira en 480 min'],
    date: '2026-12-04',
    receiptsDir: tmp,
    context: {
      whenUtc: '2026-12-04T21:55:42Z',
      commit: 'f004637057e43bb9b5c25bd3ae5c86da1d12a910',
      dirty: false,
      node: 'v26.13.0',
      platform: 'win32-x64',
      command: 'npm run verify:pending',
    },
    ...overrides,
  };
}

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('borradores de recibo', () => {
  it('nombra el archivo con el prefijo y la fecha local', () => {
    expect(receiptFileName('PL1-VERCEL-PREVIEW', '2026-12-04')).toBe(
      'PL1-VERCEL-PREVIEW-2026-12-04.md'
    );
    expect(localDate(new Date(2026, 11, 4, 23, 30))).toBe('2026-12-04');
    expect(localDate(new Date(2026, 0, 1, 0, 5))).toBe('2026-01-01');
  });

  it('el texto se marca como borrador y no promete evidencia', () => {
    const text = renderDraftReceipt(draft());
    expect(text).toContain('Borrador automático, sin revisar');
    expect(text).toContain('No mueve ninguna casilla');
    expect(text).toContain('posts 1');
    expect(text).toContain('f004637057e43bb9b5c25bd3ae5c86da1d12a910');
    expect(text).toContain('dirty: false');
  });

  it('escribe una vez y no pisa el archivo existente', () => {
    const first = writeDraftReceipt(draft());
    expect(first.written).toBe(true);
    expect(first.path).toMatch(/PL1-VERCEL-PREVIEW-2026-12-04\.md$/);
    const file = path.join(tmp, 'PL1-VERCEL-PREVIEW-2026-12-04.md');
    const original = fs.readFileSync(file, 'utf8');

    const second = writeDraftReceipt(
      draft({ summary: 'otra corrida', details: ['HTTP 200'], context: { ...draft().context, dirty: true } })
    );
    expect(second.written).toBe(false);
    expect(second.path).toBe(first.path);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(fs.readdirSync(tmp)).toEqual(['PL1-VERCEL-PREVIEW-2026-12-04.md']);
  });
});
