# CUEVA

Aplicación de CUEVA para gestionar alumnos, membresías y entrenamientos. La
versión pública está en [cueva-gym.vercel.app](https://cueva-gym.vercel.app).

## Estado verificado — 1 de diciembre de 2026

Según la evidencia de producción reportada el 1 de diciembre en el PR #107,
Vercel servía `2a8880f` y Supabase registraba 45 migraciones, incluidas las de
historial, edición y auditoría de entrenamientos. Es una foto histórica, no una
nueva comprobación alojada ni una afirmación sobre el despliegue vigente.

- **Acceso:** ingreso por correo, invitación administrativa, registro personal,
  recuperación de contraseña y opción «Mantener sesión iniciada». El DNI se
  usa sólo como dato opcional de la ficha.
- **Administración:** Inicio, gestión de alumnos, cuotas, pagos, vencimientos,
  comprobantes, catálogo, videos, edición y publicación de rutinas.
- **Portal del alumno:** rutinas asignadas, registro e historial de
  entrenamientos, membresía, comprobantes y avisos.
- **Entrenamientos:** las pruebas en producción cubrieron guardado, historial,
  edición administrativa, auditoría, borrado propio y aislamiento entre dos
  alumnos. En esa revisión, editar o borrar con una revisión anterior podía agotar el
  tiempo de espera. El PR #108 integra la corrección de código SQL; su aplicación
  y aceptación en la base alojada no se verificaron en esta revisión.
- **Avisos:** las rutinas y los comunicados tienen envío Push programado.
  La evidencia previa reporta la recepción de una prueba individual en un celular;
  no se repitió la prueba de entrega.
  [Operación de avisos](docs/operations/CUEVA-STUDENT-NOTICES.md).

Quedan pendientes la renovación mensual individual de membresías, el envío
programado de recordatorios de cuotas y el uso de rutinas sin conexión.
Los informes del 19 y 24 de noviembre son referencias históricas.
[PR y estado de revisión](https://github.com/MatiasEzequielPereyra/CuevApp/pulls).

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
