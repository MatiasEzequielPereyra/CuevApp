# CUEVA

Aplicación de CUEVA para gestionar alumnos, membresías y entrenamientos. La
versión pública está en [cueva-gym.vercel.app](https://cueva-gym.vercel.app).

## Estado verificado — 4 de diciembre de 2026

La [entrega #114](https://github.com/MatiasEzequielPereyra/CuevApp/pull/114)
está publicada. Supabase tiene 56 migraciones registradas. El
[checkpoint](docs/engineering/checkpoint.md#estado-operativo--2026-12-04)
registra el commit servido, las pruebas y los próximos pasos.

- **Acceso:** ingreso por correo, invitación administrativa, registro personal,
  recuperación de contraseña y opción «Mantener sesión iniciada». El DNI se
  usa sólo como dato opcional de la ficha.
- **Administración:** gestión de alumnos, cuotas, pagos, vencimientos,
  comprobantes, catálogo, videos, edición y publicación de rutinas. La tarjeta
  **Próximos a vencer** abre una lista filtrada desde hoy hasta dentro de tres
  días. Incluye primeras cuotas con fecha configurada y membresías vigentes
  que terminan en ese plazo.
- **Portal del alumno:** rutinas asignadas, registro e historial de
  entrenamientos, membresía, comprobantes y avisos.
- **Membresías y transferencias:** renovación individual activa. La vigencia
  comienza con el pago completo confirmado. El gimnasio puede habilitar el
  pago por transferencia con titular y alias. El CBU/CVU es opcional y el
  comprobante queda pendiente de aprobación. El administrador puede configurar
  el plazo de la primera cuota, incluso si ya está abierta y sigue sin pagos.
- **Avisos:** sigue activo el job de avisos de rutinas y comunicados. Los
  recordatorios automáticos de membresía siguen pendientes de activación.
  [Operación de avisos](docs/operations/CUEVA-STUDENT-NOTICES.md).

Para retomar el desarrollo, sincronizá `main` desde GitHub y revisá el
[backlog actualizado](docs/engineering/backlog.md#trabajo-actual--2026-12-04)
y los [PR abiertos](https://github.com/MatiasEzequielPereyra/CuevApp/pulls).
El trabajo de Rutinas está documentado en el
[encargo CUEVA-RUTINAS-UX-001](docs/engineering/CUEVA-RUTINAS-UX-001.md).

## Orden de lectura

1. [Checkpoint e historial de entregas](docs/engineering/checkpoint.md).
2. [Encargo CUEVA-001A](docs/engineering/CUEVA-001A-task.md), complementado por la instrucción posterior de continuar localmente sin nuevos accesos a Supabase o Mozilla.
3. [Especificación vigente de cuotas, vencimientos, comprobantes y notificaciones](docs/product/CUEVA-FINANZAS-COMPROBANTES-NOTIFICACIONES-V1.md).
4. [Contexto funcional maestro e histórico](docs/product/CUEVA-MASTER-PRODUCT-CONTEXT-V1.md).
5. [Protocolo del Orchestrator](docs/engineering/ORCHESTRATOR-CUEVA-V2.md).
6. [Decisiones técnicas y aceptación](docs/architecture/decisions.md).
7. [Backlog](docs/engineering/backlog.md).
8. [Procedencia y hashes](docs/engineering/source-manifest.json).

Las instrucciones posteriores del usuario y el encargo acotado prevalecen sobre
el contexto y el protocolo general. El ejecutor no publica, integra ni despliega.

## Desarrollo local

Usar Node 22.14.0 y npm 10.9.2. La interfaz base se puede iniciar sin `.env` ni
cuentas. Los recorridos autenticados usan las pruebas de Supabase local.

Desde un checkout limpio en otra computadora, sincronizá el punto de partida.

```sh
git switch main
git pull --ff-only origin main
```

```sh
npm ci
npm run dev
```

Abrir [http://127.0.0.1:3000](http://127.0.0.1:3000). `dev` y `start` escuchan
solo en loopback. Para ejecutar el build de producción: `npm run build` y luego
`npm start`. El puerto 3000 debe estar libre.

## Verificación

```sh
npx playwright install chromium webkit
npm run verify
npm audit --audit-level=critical
npm run verify:sources
```

`verify` incluye lint, typecheck, build y pruebas. Ver
[procedimiento y límites](docs/engineering/verification.md).
La [comparación del logo](evidence/logo-comparison.html) se abre como HTML local.

## Estructura

- `src/app`: App Router, metadata, página y estilos globales con variables de tema.
- `src/components/brand`: símbolo de marca accesible.
- `src/components/theme` y `src/lib/theme.ts`: elección claro/oscuro/sistema,
  inicialización antes del primer pintado y persistencia solo de apariencia.
- `public/brand`: SVG provisional trazado del logo, sin controles de Instagram.
- `tests`: integridad documental y navegador sobre el build de producción.
- `.github/workflows`: verificación sin pasos de despliegue ni secretos.
- `docs`: fuentes originales, procedencia, decisiones, backlog y checkpoint.
- `evidence`: comparación y resultados de esta entrega; `runs/` es salida temporal.

## Operación

Supabase gestiona Auth, datos y archivos privados. Vercel publica la aplicación
desde `main`. El [backlog](docs/engineering/backlog.md) registra el trabajo
pendiente y el [protocolo](docs/engineering/ORCHESTRATOR-CUEVA-V2.md) describe
la revisión y publicación.
