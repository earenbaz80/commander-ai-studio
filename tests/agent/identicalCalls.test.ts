/**
 * Aviso de la guardia de lecturas cuando la repetición es sobre un archivo que
 * la propia sesión escribió (`G1-D2-04`): el mensaje tiene que citar la edición
 * y mandar a `shell.run`/`read_diagnostics`, no al genérico «usa lo que
 * devolvió». Los umbrales no cambian: 2.ª avisa, 3.ª falla y 4.ª corta.
 */
import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { LoopGuard } from '../../src/agent/identicalCalls.js';

const read = (path: string) => ({ path });
const edit = (path: string, oldString = 'viejo', newString = 'nuevo') => ({
  path,
  oldString,
  newString,
});

describe('aviso de relectura de un archivo que la sesión escribió', () => {
  test('la segunda lectura cita la edición, no la tool, y manda a verificar', () => {
    const guard = new LoopGuard();
    guard.succeeded('fs.edit', edit('faro.txt'), '/repo');

    assert.equal(guard.repeat('fs.read', read('faro.txt'), '/repo'), null, 'la primera se ejecuta');
    const second = guard.repeat('fs.read', read('faro.txt'), '/repo');
    assert.equal(second?.action, 'warn');
    assert.match(second!.message, /Sin cambios en faro\.txt/);
    assert.match(second!.message, /lo escribiste en esta sesión/);
    assert.match(second!.message, /shell\.run o read_diagnostics/);
    assert.match(second!.message, /lee sólo el rango que falte/);
    assert.doesNotMatch(second!.message, /Ya pediste el mismo input/);
  });

  test('el escalado sigue igual: fallo explícito y corte en la cuarta', () => {
    const guard = new LoopGuard();
    guard.succeeded('fs.write', read('faro.txt'), '/repo');
    guard.repeat('fs.read', read('faro.txt'), '/repo');
    assert.equal(guard.repeat('fs.read', read('faro.txt'), '/repo')?.action, 'warn');

    const third = guard.repeat('fs.read', read('faro.txt'), '/repo');
    assert.equal(third?.action, 'refuse');
    assert.match(third!.message, /bucle de lectura sobre faro\.txt/);
    assert.match(third!.message, /un archivo que ya escribiste/);

    const fourth = guard.repeat('fs.read', read('faro.txt'), '/repo');
    assert.equal(fourth?.action, 'cut');
    assert.deepEqual(fourth?.cut, { guard: 'reads', tool: 'fs.read', attempts: 4 });
  });

  test('repetir la lectura de otro archivo conserva el aviso genérico', () => {
    const guard = new LoopGuard();
    guard.succeeded('fs.edit', edit('otro.txt'), '/repo');
    guard.repeat('fs.read', read('faro.txt'), '/repo');

    const second = guard.repeat('fs.read', read('faro.txt'), '/repo');
    assert.equal(second?.action, 'warn');
    assert.match(second!.message, /Ya pediste el mismo input a fs\.read/);
    assert.doesNotMatch(second!.message, /ya escribiste/);
  });

  test('la ruta absoluta del archivo escrito cuenta como la misma lectura', () => {
    const guard = new LoopGuard();
    guard.succeeded('fs.edit', edit('faro.txt'), '/repo');
    guard.repeat('fs.read', read('faro.txt'), '/repo');

    const second = guard.repeat('fs.read', read('/repo/faro.txt'), '/repo');
    assert.equal(second?.action, 'warn', 'la clave resuelta ya unía las dos formas');
    assert.match(second!.message, /Sin cambios en \/repo\/faro\.txt/);
  });
});
