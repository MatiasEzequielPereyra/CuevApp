# Backlog de CUEVA

## Trabajo actual — 2026-12-04

| Trabajo | Estado |
| --- | --- |
| [CUEVA-RUTINAS-UX-001](CUEVA-RUTINAS-UX-001.md) | [PR #116](https://github.com/MatiasEzequielPereyra/CuevApp/pull/116) en borrador al verificar. Ajusta la presentación y el retiro completo de rutinas con una confirmación. |
| [Adaptadores de salida de rutinas, PR #115](https://github.com/MatiasEzequielPereyra/CuevApp/pull/115) | Borrador observado. Revisar el estado antes de trabajar sobre los mismos archivos. |
| Recordatorios financieros | Código y esquema disponibles. Activación programada y prueba de recepción pendientes. |
| Transferencia desde apps bancarias | Selector de comprobantes disponible. Apertura directa de Mercado Pago, precarga y menú Compartir en teléfonos físicos pendientes de verificación. |
| Rutinas sin conexión | Pendiente. |

La renovación individual, el pago por alias, la edición de la primera cuota y
la tarjeta de próximos vencimientos ya están operativos según el
[checkpoint](checkpoint.md#estado-operativo--2026-12-04). Las secciones
anteriores a esta fecha se conservan como historial.

## Estado histórico reconciliado — 2026-11-24

Main verificado `425e23aa3e5d28a1d2ba08c41084e5bba021f297` incluye #82 y
#84–#87: CUEVA-006E ya integrada; los fallos y estados abiertos de noviembre
19/20 se conservan abajo como historia. Vencimientos, CUEVA-006D y CUEVA-005
mantienen sus baselines. PR pendientes: #75 documentación y borrado seguro,
#83 registro personal apagado por defecto y #88 entrenamiento en Draft.

[Reconciliación y entrega del 24/11](REPO-STATUS-2026-11-24.md): procedencia,
límites, ramas y prueba de lease. Sin borrados de ramas ni cambios alojados.
Producción READY en main y 33 migraciones son resultados informados por el
Orchestrator el 24/11, no verificaciones remotas nuevas de este ejecutor.
La activación del registro, SQL de entrenamiento, Cron, entrega Push y offline
no se dan por realizados. Esta sección prevalece sobre las fotos inferiores.

## Foto histórica — 2026-11-20

- **CUEVA-006D:** PR #67 integrado en `main`; cerrado. Ver [encargo y handoff](CUEVA-006D-task.md).
- **CUEVA-006E:** implementación terminada y PR #82 abierto contra `main`, en `feature/cueva-006e-exercise-mention-preview`. Los cinco workflows asociados al PR pasaron en HEAD `9807876c0ccf1bbf9ad5c6bcbee5c60213b417a0`; la reconciliación documental genera un nuevo HEAD cuyos checks deben confirmarse antes de integrar. No se ha mergeado ni desplegado a producción. Ver [PR #82](https://github.com/MatiasEzequielPereyra/CuevApp/pull/82) y [cierre técnico](CUEVA-006E-closure.md).
- **CUEVA-PWA-INSTALL-001:** instalación guiada Android/iOS integrada en main mediante PR #80. La lectura offline de rutinas sigue siendo un alcance distinto y pendiente.
- CUEVA-003B Vencimientos y CUEVA-006D permanecen cerradas. No reabrir ni alterar esos baselines.

Esta sección supersede los estados anteriores de tracks que contradigan los incrementos y PR indicados; las secciones inferiores se conservan como historial.

## Foto histórica reconciliada — 2026-11-19

- Fuente principal: [foto operativa y auditoría de ramas](REPO-STATUS-2026-11-19.md), sobre `main` `aa7cd3604141`.
- Integrados y desplegados en Vercel: portal del alumno, cuentas/cambio de contraseñas y correo, Mi Membresía, alumnos, pagos, comprobantes, vencimientos, editor de rutinas con bloques y texto libre con menciones. El último deployment de producción figura READY, sin atribuirle recorridos autenticados no comprobados.
- Supabase Hosted: **33 migraciones**, incluida `cueva_student_assigned_exercises` (RPC alojada), `cueva_student_email_sync` y `cueva_routine_text_mentions`. Verificar permisos y recorridos con usuarios autorizados antes de cerrar aceptación funcional.
- CUEVA-005: bandeja y lógica de envíos implementadas, pero **cron y pg_net no instalados** en Hosted, por lo tanto no declarar los recordatorios automáticos operativos. Entrega Push real y aceptación alojada pendientes.
- CUEVA-006: registro de entrenamiento y resultados históricos pendientes; la consulta sin conexión de rutinas también pendiente.
- Siguiente implementación técnica pendiente: CUEVA-006E, rama sin integrar y con fallo de prueba E2E `mi-rutina.integration.mjs` en fresh; no fusionar hasta corregir, revalidar y auditar.
- Mantenimiento: 25 ramas de PRs merged y SHAs iguales a sus HEAD están preparadas para limpieza, **pero el borrado remoto no fue ejecutado**; otras siete se conservan para evaluación adicional, además de `main`. No ejecutar eliminación masiva por antigüedad.
- El contenido más abajo conserva su valor histórico; sus estados REVIEW/NOT_STARTED son anteriores y no reemplazan estas observaciones verificadas.

## Incremento vigente — CUEVA-006C, 2026-11-06

REVIEW local: catálogo de rutinas/plantillas, días, bloques con vueltas comunes,
objetivos por peso/repeticiones o tiempo y selección múltiple paginada. Video desde
galería (50 MB, solo admin) aprobado posteriormente por el usuario; lectura privada
por ejercicios de la última publicación. Legado preservado y conversión explícita.
[Entrega y límites](CUEVA-006C-review.md). Integración, bucket/migraciones alojadas,
revisión independiente y producción pendientes. No completa resultados, temporizador,
offline ni el MVP. Las notas previas de videos pendientes son historia de entregas.

## Cambio vigente — CUEVA-006B, 2026-11-06

REVIEW local: catálogo básico y constructor principal por bloques/ejercicios.
El usuario reemplaza expresamente la nota principal de 006A por estructura;
las notas previas quedan como observaciones sin conversión. Plantillas estructuradas
y consulta de objetivos; registro de resultados, videos, imágenes, archivos y
offline siguen pendientes. [Encargo](CUEVA-006B-task.md). 006A continúa REVIEW;
no confundir su evidencia anterior con pruebas nuevas de este incremento.

## Incremento vigente — CUEVA-006A, 2026-11-06

REVIEW local: rutinas libres, una nota por ficha, borrador autoguardado en
base con revisión, publicación explícita e historial, plantillas copiadas y
consulta de la última publicación por el alumno vinculado. [Encargo](CUEVA-006A-task.md)
y [modelo](../architecture/routines.md). Integración, migración y validación
alojadas pendientes del Orchestrator. Ejercicios estructurados, videos, resultados
de entrenamiento y lectura offline continúan pendientes; CUEVA-006 completo
no se declara terminado. El cierre de acceso vigente del checkpoint prevalece
sobre estados históricos de identidad/correo que se conservan debajo.

**Estado vigente 2026-11-03:** el acceso usa correo obligatorio e invitación con contraseña propia; el primer administrador está operativo. El correo integrado es temporal solo para el propietario; altas y recuperación de alumnos siguen bloqueadas. CUEVA-UI-001 prepara el panel visual; alumnos, pagos y comprobantes todavía no tienen datos operativos. Ver [checkpoint](checkpoint.md). Los estados contradictorios inferiores son históricos.

**Actualización posterior:** CUEVA-002J ACCEPTED LOCAL; plantillas, bootstrap y
procedimiento local comprobados. Preparación alojada con acceso apagado y primera
prueba controlada pendientes; ver checkpoint. No se cambian proveedor ni requisitos.

**Estado vigente 2026-11-03:** CUEVA-002I aceptada localmente para integrar apagada;
Auth alojado aún pendiente. SMTP Gmail guardado, entrega no probada. Siguiente
incremento: [CUEVA-002J](CUEVA-002J-task.md), plantillas reales y preparación
operativa de bootstrap/reconciliación. Los estados antiguos de abajo son historia.

**Actualización 2026-10-29:** el usuario confirmó correo obligatorio para todos
los alumnos y eliminó el acceso por DNI. Esta decisión reemplaza los requisitos
anteriores de ingreso DNI/sin correo que aparecen abajo como historia; el alta
sigue a cargo de administradores. Próximo encargo: [CUEVA-002C](CUEVA-002C-task.md).

El [contexto maestro](../product/CUEVA-MASTER-PRODUCT-CONTEXT-V1.md) define V1.
Los tracks no equivalen a tareas aceptadas ni autorizan implementar todo su alcance. CUEVA-001A: **DEPLOYED**, aceptación independiente e integración verificadas en PR #1. CUEVA-001 tiene su fundación desplegada; quedan las funciones de los tracks posteriores. El encargo actual es [CUEVA-002A](CUEVA-002A-task.md), **ACCEPTED** como investigación documental, sin Auth implementada ni mecanismo aceptado.

| Track | Estado | Alcance que debe conservarse | Dependencias / aceptación futura |
| --- | --- | --- | --- |
| CUEVA-001 | DEPLOYED | Fundación, contexto, arquitectura propuesta, marca, temas y verificación local. CUEVA-001A es este incremento. | Auditoría, integración y primer despliegue verificados; ver checkpoint. |
| CUEVA-002 | IN_PROGRESS | CUEVA-002A aceptada como investigación: diseño documental; alta administrativa DNI/email o ambos, identidad única, contraseña temporal individual y cambio obligatorio, perfiles y permisos del socio. | D007 PROPOSED; sin Auth implementada; E1–E6 no probados y E3 bloqueado. Requiere auditoría y decisiones operativas. |
| CUEVA-003 | NOT_STARTED | Cuota mensual general, vencimiento individual, pagos parciales, movimientos idempotentes, saldos e historial económico. | CUEVA-002; Nico decide excepciones de renovación y mora; sin bloqueo universal por deuda. |
| CUEVA-004 | NOT_STARTED | Comprobantes privados, validación de archivos, revisión pendiente/confirmado/rechazado, confirmación administrativa. | CUEVA-003; alumno no confirma; adjuntar no acredita dinero. |
| CUEVA-005 | NOT_STARTED | Un email un día antes del vencimiento en America/Argentina/Buenos_Aires, cuota pendiente total/parcial, email habilitado, deduplicación e intentos. | CUEVA-003; proveedor pendiente; Email pendiente no impide usar la cuenta; aceptación no equivale a entrega del correo. |
| CUEVA-006 | NOT_STARTED | Una nota principal por alumno tipo Keep, borradores autoguardados, publicación explícita, plantillas copiadas, ejercicios opcionales y resultados persistentes retomables. | CUEVA-002; versiones publicadas y resultados históricos se preservan; texto no se interpreta automáticamente. |
| CUEVA-007 | NOT_STARTED | Biblioteca común autorizada, cámara/galería/YouTube, instrucciones y videos reutilizables. | CUEVA-002 y asociación con CUEVA-006; límites de almacenamiento pendientes. No retrasar pagos/rutinas. |
| CUEVA-008 | NOT_STARTED | PWA instalable, manifest/íconos, lectura offline de rutinas y aceptación integral. | Tracks esenciales aceptados; privacidad de caché, pruebas reales finales, integración y despliegue por Orchestrator. |

## Posterior al MVP (V1.1/V2)

- Asistencia manual/QR dinámico; dispositivo de exhibición pendiente.
- Push, sistema completo de avisos internos y mensajes manuales.
- Estadísticas, gráficos, constancia y progreso avanzado (V1 solo conserva resultados).
- Cobros online, integraciones sociales, apps nativas y automatizaciones avanzadas.

## Pendientes de producto e infraestructura

Nombre del socio, color secundario, dominio, proveedor de correo, límites de video,
retención de datos, excepciones administrativas y configuración final de hosting.
No bloquean esta fundación; no se resuelven por inferencia.

## Deuda de mantenimiento

- CUEVA-002A: [diseño documental](../architecture/identity-feasibility.md), D007
  PROPOSED. Vía candidata IdP + Custom OIDC con email opcional, no factibilidad
  operativa PASS. Pendientes: decisión de proveedor/operador/costos y proceso de
  entrega/recuperación; E1–E6 sin prueba integrada. CUEVA-002B solo se propone como
  spike aislado posterior y condicionado, no está READY ni autorizado todavía.

- ESLint 9 fuera de soporte: evaluar cadena compatible antes de ampliarla; no forzar peers incompatibles ni confundir npm audit sin hallazgos con soporte vigente.
- SVG aceptado para la fundación como reconstrucción; maestro vectorial pendiente.

## Próximo incremento acotado

[CUEVA-002B-LOCAL](CUEVA-002B-LOCAL-task.md): READY, laboratorio local de cambio
temporal. No autoriza proveedor remoto ni sustituye E6 de la prueba integrada.

## Gestión administrativa de alumnos

CUEVA-ALUMNOS-001 incorpora fichas separadas de las cuentas, correo obligatorio y
DNI opcional exclusivamente administrativo. Alta/búsqueda/edición locales para
revisión; migración alojada y publicación pendientes. Sin invitaciones ni pagos.

## Cuotas y pagos — incremento administrativo

CUEVA-003A en REVIEW local: configuración de precio, períodos mensuales explícitos,
pagos parciales/completos y anulaciones trazables. Aplicación alojada e integración
pendientes. Sin anticipos, cobros online, adjuntos, recordatorios ni acceso económico
para alumnos. Ver [informe](CUEVA-003A-review.md).

## Invitaciones de alumnos

Preparación de incorporación desde ficha con opción predeterminada y estado de
invitación. Conservación de ficha y control de duplicados; migración/habilitación
de correo alojadas requieren revisión del Orchestrator.

Reconciliación de invitación SMTP 535: incremento local acotado
[CUEVA-INVITACION-RECUPERACION-001](CUEVA-INVITACION-RECUPERACION-001-task.md),
REVIEW; laboratorio nuevo 66/66 PASS. Recupera la identidad preparada exacta; no reabre altas, no implementa
reconciliador general ni cambia proveedor. Estado remoto de PR25 prevalece sobre
las notas históricas: migración aplicada, entrega/primer acceso de alumno sin verificar.


## Especificación vigente: finanzas, comprobantes y notificaciones

Las decisiones aprobadas posteriores para vencimientos individuales, auditoría de cambios, recordatorios de 5 y 1 día, canales, reintentos, recuperación, comprobantes, pagos administrativos, vinculación de archivos, retención y sección **Mi Membresía** están consolidadas en [CUEVA-FINANZAS-COMPROBANTES-NOTIFICACIONES-V1.md](../product/CUEVA-FINANZAS-COMPROBANTES-NOTIFICACIONES-V1.md). Ese documento prevalece sobre las reglas antiguas de este backlog y del contexto maestro cuando exista contradicción.

### Tracks actualizados por la especificación

| Track | Estado de referencia auditado | Trabajo pendiente |
| --- | --- | --- |
| CUEVA-003 — cuotas y vencimientos | Motor financiero base integrado; vencimiento individual parcial | Recurrencia mensual, calendario individual, cambios auditados, medios de pago finales y pruebas de límites de mes |
| CUEVA-004 — comprobantes | Pendiente en la auditoría de infraestructura | Storage privado, validación, presentaciones, revisión, asociación con pagos, estados automáticos y retención |
| CUEVA-005 — notificaciones | Pendiente en la auditoría de infraestructura | Scheduler, dos recordatorios, canales, configuración, reintentos, alertas y recuperación |
| CUEVA-MEM — Mi Membresía | Requisito aprobado; pendiente | Consulta de cuota, saldo, vencimiento, historial y comprobantes |

Los estados son observaciones de auditoría, no garantías de producción. Verificar nuevamente antes de implementar.
