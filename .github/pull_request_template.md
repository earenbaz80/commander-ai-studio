## Qué cambia

<!-- Una o dos frases: qué hace y por qué. -->

## Checks

- [ ] `npm run typecheck` en verde
- [ ] `npm run test:node` en verde

## E2E de la extensión (C1–C4)

**Si este PR viene de un fork, `vscode-e2e` no corre y C1–C4 no se miden.** Los
secretos no llegan a los jobs de un PR desde un fork, así que el preflight de
`GEMINI_API_KEY` fallaría siempre por una clave que no puedes cargar. En un PR
contra `main` desde el propio repo, el job sí corre y necesita el secreto cargado
en Settings → Secrets and variables → Actions. Detalle en
[docs/parity/f4a-c1-c4-runbook.md](docs/parity/f4a-c1-c4-runbook.md).

## Evidencia y runbooks

Los runbooks operativos y los recibos están indexados en
[docs/parity/README.md](docs/parity/README.md). Si el PR toca los conectores de GitHub o mueve
un criterio de PL5, el refresco real tiene su procedimiento en
[docs/parity/pl5-github-refresh-runbook.md](docs/parity/pl5-github-refresh-runbook.md).
