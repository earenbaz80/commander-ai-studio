/**
 * Adaptador de despliegue sin proveedor.
 *
 * Vercel se retiró del árbol el 2026-12-05 y G3 todavía no eligió reemplazo.
 * Este adaptador sostiene el contrato y el preflight local —que no dependen de
 * ninguna cuenta— pero no publica: sin proveedor no se finge un deployment.
 * Las rutas responden desactivado y la UI lo explica.
 */
import { describeProject } from './adapter';
import { preflightRelease } from './preflight';
import type {
  DeploymentAdapter,
  DeploymentRecord,
  DeploymentStatus,
  PreflightInput,
  PreflightResult,
  ProjectDescriptor,
} from './types';

/** Identificador visible en `/api/deploy/status` y en la UI. */
export const NO_DEPLOY_PROVIDER_ID = 'none';

const UNAVAILABLE =
  'No hay proveedor de hosting elegido (G3): la publicación remota está desactivada.';

export class UnconfiguredDeploymentAdapter implements DeploymentAdapter {
  readonly id = NO_DEPLOY_PROVIDER_ID;
  readonly configured = false;

  async detectProject(root: string): Promise<ProjectDescriptor> {
    return describeProject(root);
  }

  async preflight(input: PreflightInput): Promise<PreflightResult> {
    return preflightRelease(input.release.dir);
  }

  private unavailable(): never {
    throw new Error(UNAVAILABLE);
  }

  async deploy(): Promise<DeploymentRecord> {
    return this.unavailable();
  }

  async promote(): Promise<DeploymentRecord> {
    return this.unavailable();
  }

  async rollback(): Promise<DeploymentRecord> {
    return this.unavailable();
  }

  async status(): Promise<DeploymentStatus> {
    return this.unavailable();
  }

  async logs(): Promise<string> {
    return this.unavailable();
  }
}
