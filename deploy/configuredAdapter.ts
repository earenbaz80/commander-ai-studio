/**
 * Selección del adaptador remoto.
 *
 * Hoy no hay proveedor elegido: Vercel se retiró del árbol el 2026-12-05 y no
 * hay reemplazo elegido. Se devuelve un adaptador sin proveedor (`configured:
 * false`) que mantiene el contrato y el preflight local, para que la UI
 * explique que la publicación remota está desactivada. No hay fallback fake
 * silencioso.
 */
import { UnconfiguredDeploymentAdapter } from './unconfiguredAdapter';
import type { DeploymentAdapter } from './types';

export function createConfiguredDeploymentAdapter(): DeploymentAdapter {
  return new UnconfiguredDeploymentAdapter();
}
