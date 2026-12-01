# CUEVA-ENTRENAMIENTOS-CONFLICTO-001

PostgREST 14 puede volver a ejecutar una transacción cuando una RPC devuelve
`40001`. Una revisión de entrenamiento desactualizada no cambia entre
intentos. La migración `20261201132706_cueva_workout_revision_conflicts.sql`
usa `PT409` en las tres comparaciones de revisión de Entrenamientos.
PostgreSQL conserva su código `40001` para fallos de serialización.
[Incidencia documentada por Supabase](https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b)
· [Códigos HTTP de PostgREST](https://docs.postgrest.org/en/stable/references/errors.html)

## Orden de aplicación

1. Identificar el despliegue activo y cotejar el historial alojado con los
   archivos de Git. Verificar las funciones privadas de edición de alumno,
   edición de administrador y borrado, sus firmas, permisos y propietarios.
   Guardar las tres definiciones verificadas con `pg_get_functiondef` para
   una reversión. Las dependencias son las migraciones
   `20261121120000_cueva_workout_tracking.sql`,
   `20261125193000_cueva_workout_delete.sql` y
   `20261127210000_cueva_workout_admin_access.sql`. Confirmar también
   `20261129210000_cueva_workout_admin_audit_read.sql` para el control de
   auditoría. Los identificadores del historial alojado pueden diferir.
2. Publicar primero la aplicación compatible. Confirmar que el despliegue
   activo incluye el manejo de `PT409` y `40001` en PATCH y DELETE. La
   compatibilidad por sí sola no detiene los reintentos del SQL anterior
   en PostgREST 14. Esperar a la aplicación de SQL antes de probar conflictos
   con revisiones obsoletas en el entorno alojado.
3. Con autorización operativa separada, aplicar únicamente
   `20261201132706_cueva_workout_revision_conflicts.sql`. Su SHA-256 de
   referencia es `c678e9bf5f89e3a740fdacb32bb59d3ce35af10dd5cb986b85f3f1c1dc7a4cc8`.
   La transacción sustituye tres cuerpos con `CREATE OR REPLACE FUNCTION`.
   Verificar el nuevo código y los mismos propietarios, firmas, grants y
   `search_path`. Las funciones públicas y las tablas quedan fuera del DDL.
4. Después del cambio, y solo con autorización de prueba alojada, usar un
   registro sintético para comprobar los tres 409, que cada solicitud se
   ejecuta una vez, y que el registro, las series y la auditoría conservan
   su estado. Comprobar edición válida, reenvío idéntico y baja autorizada.
   Conservar el historial de auditoría.

## Reversión

Mantener una versión de la aplicación que admita ambos códigos cuando sea
posible. Si es imprescindible volver a una que solo admita `40001`, restaurar
primero las tres funciones desde las definiciones guardadas mediante una nueva
migración autorizada. Verificar los cuerpos y permisos antes de revertir el
despliegue. El retorno al SQL anterior reintroduce el riesgo de reintentos en
PostgREST 14. La reversión modifica definiciones y conserva todos los datos de
entrenamiento y auditoría.

## Prueba dirigida

`tests/e2e/workout-conflicts.integration.mjs` usa Auth, PostgREST y la API real
en un stack desechable. Cubre tres conflictos, acceso anónimo y ajeno, edición,
reenvío idéntico, borrado válido y conservación de auditoría. En el ensayo con
PostgREST 14.5, un `db-pre-request` local incrementa una secuencia solo para las
tres RPC. La secuencia cuenta también los intentos de transacciones revertidas.
Con `CUEVA_WORKOUT_COUNT_TRANSACTIONS=1`, la prueba comprueba que cada conflicto
incrementa el contador una sola vez. El nombre y condición del contador se
limitan al laboratorio. La matriz habitual usa el PostgREST del CLI y ejecuta la
misma prueba de HTTP y estado sin ese contador.

## Inventario aparte de `40001`

La búsqueda en Git encontró otros usos explícitos. La tabla agrupa las
definiciones alcanzables por módulo, incluidas dependencias internas del writer
de rutinas. Se conservan también las versiones históricas de las migraciones.

| Módulo | Definición y uso |
| --- | --- |
| Rutinas | `cueva_private.routine_write` en `20261106223307_cueva_routine_days.sql` usa `40001` en revisiones de plantilla y borrador y en la precondición de publicación. `cueva_private.routine_text_write` en `20261116120000_cueva_routine_text_mentions.sql` delega al writer anterior y usa el mismo código en revisión o coherencia del documento y la publicación. |
| Catálogo de ejercicios | `cueva_private.exercise_write` en `20261121120000_cueva_workout_tracking.sql` usa `40001` en dos comparaciones de revisión del catálogo. La firma anterior delega en la nueva. Estos dos casos no pertenecen al historial de entrenamiento. |
| Comprobantes | `cueva_private.receipt_review` en `20261107100100_cueva_payment_receipts.sql` usa `40001` cuando el comprobante ya tiene una decisión distinta. |

El inventario es estático. Quedan fuera la reproducción y modificación de
conflictos de estos módulos, y la validación de sus definiciones alojadas.
