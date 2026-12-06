/**
 * Gate de trabajo (G1-CLOSE-WITHOUT-WORK).
 *
 * Una tarea puede declarar rutas que el agente debe haber editado antes de
 * aceptar un cierre. Es opt-in: sin `workContract`, este gate no interviene y
 * las tareas de sólo lectura (T5) siguen cerrando como siempre.
 *
 * Sólo cuentan las ediciones aplicadas (`fs.edit`/`fs.write` con `ok`); una
 * propuesta (`fs.propose.*`) no cambia el workspace y no satisface el contrato.
 */
import { resolveToolPath } from './identicalCalls.js';
import type { WorkContract } from './types.js';
import type { ClosingDecision } from './verifyGate.js';

/** Rechazos tolerados antes de cerrar la corrida como incompleta. */
export const MAX_WORK_REFUSALS = 2;

export class WorkGate {
  private contract: WorkContract | null = null;
  // Sin `process` en el bundle del navegador: `start`/`resume` pasan el cwd real.
  private root = '.';
  private applied = new Set<string>();
  private refusals = 0;

  constructor(contract?: WorkContract | null, root?: string) {
    this.configure(contract, root);
  }

  /** Reinicia el gate para una corrida nueva (o una continuación). */
  configure(contract?: WorkContract | null, root?: string): void {
    this.contract =
      contract && Array.isArray(contract.requiredPaths) && contract.requiredPaths.length > 0
        ? { requiredPaths: [...contract.requiredPaths] }
        : null;
    this.root = root ?? '.';
    this.applied.clear();
    this.refusals = 0;
  }

  /** Una tarea sin contrato no tiene gate de trabajo. */
  active(): boolean {
    return this.contract !== null;
  }

  /** Registra una edición aplicada; las propuestas no llegan acá. */
  noteApplied(value: unknown): void {
    if (!this.contract || typeof value !== 'string' || value.length === 0) return;
    this.applied.add(resolveToolPath(value, this.root));
  }

  /** Rutas exigidas que todavía no tienen una edición aplicada. */
  missing(): string[] {
    if (!this.contract) return [];
    return this.contract.requiredPaths.filter(
      (required) => !this.applied.has(resolveToolPath(required, this.root))
    );
  }

  needsWork(): boolean {
    return this.missing().length > 0;
  }

  /** Suma un cierre rechazado y devuelve el total. */
  refusal(): number {
    this.refusals += 1;
    return this.refusals;
  }

  refusalsSoFar(): number {
    return this.refusals;
  }
}

/**
 * Aplica el gate a un intento de cierre.
 *
 * El primer rechazo devuelve el motivo al modelo; tras `MAX_WORK_REFUSALS`
 * rechazos la corrida se cierra como `gate` en vez de repetir para siempre.
 */
export function refusalForWork(gate: WorkGate): ClosingDecision {
  if (!gate.needsWork()) return { allow: true };

  const missing = gate.missing();
  const paths = missing.map((required) => `\`${required}\``).join(', ');
  const falta = missing.length === 1 ? `falta ${paths}` : `faltan ${paths}`;
  const rechazos = gate.refusal();

  if (rechazos > MAX_WORK_REFUSALS) {
    return {
      allow: false,
      fatal: true,
      text: `Gate de trabajo: ${falta}. La tarea no se cierra sin una edición aplicada con fs.edit o fs.write allí; una propuesta de fs.propose no modifica el workspace. La corrida termina sin trabajo y queda incompleta.`,
    };
  }

  // El rechazo reformula el objetivo en vez de prohibir el cierre: el modelo
  // tiene que ver la tarea que sigue abierta, no una orden de «no cierres» que
  // compite con un objetivo que sí pide cerrar.
  return {
    allow: false,
    text:
      `Gate de trabajo: el objetivo de esta tarea es dejar aplicado el cambio en ${paths} y esa edición todavía no existe. ` +
      'El próximo paso es aplicarlo con fs.edit o fs.write —una propuesta de fs.propose no modifica el workspace— y verificarlo; con la edición aplicada el cierre se acepta. ' +
      'Si de verdad no puedes, explica qué bloquea.',
  };
}
