import { useCallback, useEffect, useRef, useState, type FC } from 'react';
import { HardDrive, X } from 'lucide-react';
import type { Language } from '../i18n/translations';
import type { LocalRuntimePlan } from '../lib/localRuntimeProposal';

const LOCAL_PREFIX = 'local/';
/** El arranque automático registra el plan antes de generar; 1,5 s alcanza. */
const POLL_MS = 1500;

interface LocalStreamingNoticeProps {
  selectedModel: string;
  /** Hay una generación o corrida del agente en curso. */
  busy: boolean;
  lang?: Language;
}

const LABELS = {
  es: {
    title: 'Modo streaming',
    context: 'Contexto',
    experts: 'Expertos en CPU',
    layers: 'capas',
    hint: 'Se leen del GGUF por mmap: la velocidad depende del disco',
    dismiss: 'Descartar aviso',
  },
  en: {
    title: 'Streaming mode',
    context: 'Context',
    experts: 'Experts on CPU',
    layers: 'layers',
    hint: 'Read from the GGUF via mmap: speed depends on disk',
    dismiss: 'Dismiss notice',
  },
  de: {
    title: 'Streaming-Modus',
    context: 'Kontext',
    experts: 'Experten auf CPU',
    layers: 'Ebenen',
    hint: 'Per mmap aus der GGUF gelesen: Geschwindigkeit hängt von der Platte ab',
    dismiss: 'Hinweis schließen',
  },
};

const formatContext = (tokens: number): string =>
  tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);

interface RuntimeStatusPayload {
  success?: boolean;
  plan?: LocalRuntimePlan | null;
}

/**
 * Aviso del modo streaming fuera del panel: cuando un MoE más grande que la RAM
 * arranca solo al mandar el primer mensaje, el chat muestra que el contexto
 * quedó acotado y que los expertos van a CPU por mmap. Sin esto el arranque
 * automático se comportaba como un modelo normal y la caída de velocidad
 * parecía un fallo.
 */
export const LocalStreamingNotice: FC<LocalStreamingNoticeProps> = ({
  selectedModel,
  busy,
  lang = 'es',
}) => {
  const model = selectedModel.startsWith(LOCAL_PREFIX)
    ? selectedModel.slice(LOCAL_PREFIX.length)
    : '';
  const [plan, setPlan] = useState<LocalRuntimePlan | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // La consulta final sólo vale para la misma corrida: si el modelo cambió
  // mientras tanto, su plan no describe lo que el usuario está viendo.
  const previousRun = useRef({ busy: false, model: '' });

  const readPlan = useCallback(async (): Promise<LocalRuntimePlan | null> => {
    try {
      const res = await fetch('/api/local-models/runtime', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as RuntimeStatusPayload | null;
      const candidate = data?.success && data.plan ? data.plan : null;
      // Un plan de otro modelo no se anuncia: ya no describe el runtime actual.
      return candidate && candidate.model === model ? candidate : null;
    } catch {
      return null;
    }
  }, [model]);

  useEffect(() => {
    setDismissed(null);
    if (!model) {
      setPlan(null);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const next = await readPlan();
      if (cancelled) return;
      setPlan(next?.streaming ? next : null);
      if (busy) timer = setTimeout(() => void poll(), POLL_MS);
    };

    setPlan(null);
    void poll();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [busy, model, readPlan]);

  // Al terminar la corrida se consulta una vez más: el arranque puede haber
  // ocurrido entre el último sondeo y el final de la generación.
  useEffect(() => {
    const previous = previousRun.current;
    previousRun.current = { busy, model };
    if (!model || busy || !previous.busy || previous.model !== model) return;

    let cancelled = false;
    void readPlan().then((next) => {
      if (!cancelled) setPlan(next?.streaming ? next : null);
    });
    return () => {
      cancelled = true;
    };
  }, [busy, model, readPlan]);

  if (!model || !plan || plan.model !== model || dismissed === model) return null;

  const labels = LABELS[lang] || LABELS.es;
  const context = formatContext(plan.context);
  const experts = plan.cpuMoeLayers
    ? `${labels.experts} (${plan.cpuMoeLayers} ${labels.layers})`
    : labels.experts;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="local-streaming-notice"
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t-2 border-[var(--nc-text-accent)] bg-[var(--nc-bg-panel)] px-3 py-1.5 font-mono text-[11px] text-[var(--nc-text-accent)]"
    >
      <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="font-bold">{labels.title}</span>
      <code className="max-w-[35vw] truncate text-[var(--nc-text)]" title={plan.model}>
        {plan.model}
      </code>
      <span
        data-testid="local-streaming-context"
        title={`${plan.context} tokens`}
        className="rounded border border-cyan-400/30 bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--nc-text)]"
      >
        {labels.context} {context}
      </span>
      <span
        data-testid="local-streaming-experts"
        title={plan.notes.join(' ')}
        className="rounded border border-cyan-400/30 bg-black/25 px-1.5 py-0.5 text-[10px] text-[var(--nc-text)]"
      >
        {experts}
      </span>
      <span className="text-[10px] text-[var(--nc-text-dim)]">{labels.hint}</span>
      <button
        type="button"
        onClick={() => setDismissed(model)}
        aria-label={labels.dismiss}
        title={labels.dismiss}
        className="shrink-0 p-0.5 text-[var(--nc-text-dim)] transition-colors hover:text-[var(--nc-text)] focus-visible:outline-2 focus-visible:outline-[var(--nc-text)]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
};
