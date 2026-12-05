# Vite static example

App mínima de Vite usada para validar el publicador local de hosting estático.

## Construir

Desde la raíz del repositorio:

```bash
npx vite build examples/vite-static
```

La salida queda en `examples/vite-static/dist`.

## Publicar en local

Abre esta carpeta como proyecto en Commander y usa el panel **Publicar**: crea
una release inmutable y la sirve en `/published/<slug>/preview/` (y en
`production` al promover), sin volver a compilar y sin credenciales.

La publicación remota está desactivada: Vercel se retiró el 2026-12-05 y
todavía no hay proveedor elegido.
