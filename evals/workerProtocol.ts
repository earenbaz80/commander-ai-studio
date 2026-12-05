/**
 * Utilidades del worker de corrida (`runWorker`). Sólo las usa el hijo; el
 * padre no las importa.
 */

/** Valor de una bandera `--nombre valor` del proceso. */
export function workerFlag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

interface StepLike {
  type?: string;
  title?: string;
  content?: string;
  toolId?: string;
  status?: string;
  output?: unknown;
}

interface ToolError {
  tool: string;
  error: string;
}

/**
 * Cuenta tools y guarda la respuesta final. Cada serie escucha el evento que
 * persiste su camino: `tool_call` en las tareas y `tool_result` en los
 * escenarios (las sesiones del servidor guardan el resultado, no la llamada).
 *
 * Además del recuento, conserva la secuencia de tools, los títulos de pasos y
 * los errores de tools. El workspace temporal se borra al terminar la corrida;
 * sin esta traza, una fila sólo decía «1 tool» y no qué se intentó.
 */
export function collectSteps(source: 'tool_call' | 'tool_result') {
  let toolCalls = 0;
  let answer = '';
  const toolNames: string[] = [];
  const stepTitles: string[] = [];
  const toolErrors: ToolError[] = [];
  return {
    onStep(step: StepLike): void {
      stepTitles.push(String(step.title ?? ''));
      if (step.type === source) {
        toolCalls += 1;
        toolNames.push(String(step.toolId ?? step.title ?? '?'));
      }
      if (step.type === 'tool_result' && step.status === 'failed') {
        const output = step.output as { error?: unknown } | undefined;
        const error = String(output?.error ?? step.content ?? '').trim().slice(0, 2000);
        toolErrors.push({ tool: String(step.toolId ?? step.title ?? '?'), error });
      }
      if (step.title === 'Finalizado') answer = step.content ?? '';
    },
    counts(): {
      toolCalls: number;
      answer: string;
      toolNames: string[];
      stepTitles: string[];
      toolErrors: ToolError[];
    } {
      return { toolCalls, answer, toolNames, stepTitles, toolErrors };
    },
  };
}
