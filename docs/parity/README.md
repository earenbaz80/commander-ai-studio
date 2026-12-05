# docs/parity — índice

Qué hay en esta carpeta y para qué sirve cada documento. El estado vivo de las fases y sus
casillas está en [`ROADMAP.md`](../../ROADMAP.md) (§1 y §3–§4); acá sólo se indexa la evidencia,
los runbooks y los planes. Regla de siempre: una casilla no se marca por código ni por un test
con mock; hace falta un recibo verificable en [`receipts/`](receipts/).

## Runbooks operativos

| Documento | Para qué |
| --- | --- |
| [`runbook-g1-f0.md`](runbook-g1-f0.md) | Procedimiento de F0 y del dogfooding de G1 (montaje, corridas y criterios). |
| [`threat-model-remote.md`](threat-model-remote.md) | Hoja histórica del modelo de amenazas del pair remoto; G2 y F3 se retiraron del roadmap el 2026-12-05. |
| [`f4a-evidence-runbook.md`](f4a-evidence-runbook.md) | Guion de evidencia manual de F4A en VS Code. |
| [`f4a-c1-c4-runbook.md`](f4a-c1-c4-runbook.md) | Cómo cerrar C1–C4 de F4A (incluye el job `vscode-e2e`). |
| [`f4a-c4-runbook.md`](f4a-c4-runbook.md) | Guion manual de C4: el mismo `sessionId` tras cerrar y reabrir el panel. |
| [`pl5-github-refresh-runbook.md`](pl5-github-refresh-runbook.md) | Refresco real de GitHub (PL5): GitHub App con tokens expirables, corrida y recibo. Es el camino que llevó PL5 de 6/7 a 7/7; la corrida está en [`receipts/PL5-GITHUB-REFRESH-2026-12-04.md`](receipts/PL5-GITHUB-REFRESH-2026-12-04.md). |
| [`g1-approval-cal4-human-runbook.md`](g1-approval-cal4-human-runbook.md) | Repetición de CAL4 con operador humano. |
| [`g1-approval-remeasure.md`](g1-approval-remeasure.md) | Protocolo para re-medir el p95 de aprobación. |

## Planes, métodos y decisiones

| Documento | Para qué |
| --- | --- |
| [`baseline-2026-11.md`](baseline-2026-11.md) | Baseline de F0: GitHub, línea base de 24 corridas y límites (Vercel y Linear fuera). |
| [`backlog-f1.md`](backlog-f1.md) · [`backlog-f2.md`](backlog-f2.md) | Backlogs ejecutables de F1 (CLI/TUI) y F2 (artifacts de verificación). |
| [`dogfooding-g1.md`](dogfooding-g1.md) | Plan de 5 días y 24 corridas CLI-first; días en [`dogfooding-g1-d0.md`](dogfooding-g1-d0.md) a [`dogfooding-g1-d5.md`](dogfooding-g1-d5.md). |
| [`g1-cierre-plan.md`](g1-cierre-plan.md) | Plan de cierre de G1. |
| [`g1-approval-calibration.md`](g1-approval-calibration.md) · [`g1-approval-gate-decision.md`](g1-approval-gate-decision.md) | Calibración del p95 de aprobación y la hoja de decisión que deja la salida B. |
| [`CAL4H-PLAN-2026-11-17.md`](CAL4H-PLAN-2026-11-17.md) | Plan del bloque de 40 aprobaciones humanas. |
| [`T10-REMEASURE-PLAN-2026-11-17.md`](T10-REMEASURE-PLAN-2026-11-17.md) | Plan de la re-medición de T10. |
| [`pl4-local-protocol-decision-2026-12-05.md`](pl4-local-protocol-decision-2026-12-05.md) | Hoja histórica: separó qué criterios de PL4 cerraban con el adaptador local; PL4 se retiró del roadmap el 2026-12-05 y sus recibos quedan como evidencia. |

## Recibos, evidencia e issues

| Ruta | Contenido |
| --- | --- |
| [`receipts/`](receipts/) | Recibos fechados que respaldan decisiones y casillas (F0, G1, F4A, PL4…); los de fases retiradas quedan como evidencia histórica. |
| [`evidence/`](evidence/) | Capturas y adjuntos citados por los recibos. |
| [`issues/`](issues/) | Issues de diagnóstico de G1, con su [`índice`](issues/README.md). |
