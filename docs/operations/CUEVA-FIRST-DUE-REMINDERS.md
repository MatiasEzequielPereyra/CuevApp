# Recordatorio de la primera cuota

El recordatorio se prepara el día anterior a la fecha vigente de **Primera
cuota** en Vencimientos, y se puede enviar desde la hora común de Avisos hasta
la medianoche de Buenos Aires. Usa la misma selección de primeras cuotas de
Vencimientos. El aviso funciona con una fecha configurada y sin cuota abierta.
Una cuota abierta con saldo también es elegible. Un pago total, una ficha
inactiva o una primera cuota que salió de esa categoría dejan el aviso fuera
de alcance. Un comprobante pendiente o un cambio de fecha frenan nuevos envíos.
Si se rechaza el comprobante o se restaura la fecha dentro de la ventana,
pueden continuar las entregas que todavía estaban pendientes.

Cada combinación de alumno y fecha tiene un solo aviso y una entrega por
canal. Push registra cada dispositivo por separado. El aviso y el correo
indican la fecha y remiten a Mi Membresía. Se usa el correo vigente y confirmado,
el acceso habilitado y la preferencia y suscripción Push vigentes. La tarea
escribe únicamente en el registro de notificaciones y en la bandeja. El
control financiero se hace bajo el bloqueo compartido antes del inicio de
cada envío y dentro de la transacción que inserta en Avisos. Un envío que ya
empezó ante el proveedor puede completarse aunque después cambie la cuota.

## Publicación y prueba controlada

1. Comprobar la migración `20261203182255_cueva_upcoming_dues_and_open_first_due.sql`
   y el registro efectivo de renovaciones del proyecto. Aplicar después
   `20261209162052_cueva_first_due_reminders.sql`. La opción
   `cueva_private.first_due_reminder_rollout` nace apagada. Publicar luego el
   código y comprobar el mismo estado antes de activar.
2. Probar primero en un Supabase y un deployment de ensayo aislados. El
   worker financiero existente puede procesar otros recordatorios elegibles
   del proyecto. El alcance a una ficha limita solo **Primera cuota**. En el
   aislado verificar que no existan otras cuotas ni entregas reclamables,
   preparar una cuenta habilitada con fecha de mañana y agregar un dispositivo
   de prueba. Ajustar la hora solo en ese aislado si es necesario. El ensayo
   automatizado usa Auth, PostgREST y Postgres reales con transportes externos
   de prueba para Brevo y Push.
3. Con la ficha de prueba verificada, habilitar únicamente su UUID en la
   sesión operativa privada. Mantener los secretos de Brevo, VAPID y del
   worker por los canales configurados en
   [CUEVA-005](CUEVA-005-rollout-checklist.md#5-prueba-aislada-por-canal-antes-del-cron).

   ```sql
   begin;
   select pg_advisory_xact_lock(903004001);
   update cueva_private.first_due_reminder_rollout r
     set enabled=true, only_student_id=:'cueva_test_student'::uuid, allow_all=false
     where r.singleton and exists (
       select 1 from cueva_private.first_due_reminder_state() s
       where s.student_id=:'cueva_test_student'::uuid and not s.pending_receipt
         and s.due_on=(clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date+1
     )
     returning enabled, allow_all;
   commit;
   ```

   Ejecutar con el rol operativo y exigir `UPDATE 1`. Usar el POST autenticado
   del worker después de la hora. Verificar una entrada en Avisos, una
   aceptación de Brevo, una aceptación Push y las huellas de cuotas y pagos
   sin cambios. Verificar por separado entrega al buzón y observación en el
   dispositivo. Repetir el POST cuando el resultado sea conocido y comprobar
   que los conteos se mantienen. Un resultado externo incierto requiere
   [conciliación manual](../architecture/notifications-reconciliation.md).
4. Antes de ampliar, contar en solo lectura `first_due_reminder_state()` con
   fecha de mañana y `pending_receipt=false`, verificar destinatarios
   autorizados y aprobar el volumen. Habilitar alcance general mediante una
   transacción que tome el mismo bloqueo y configure `enabled=true`,
   `only_student_id=null`, `allow_all=true`. Usar el job financiero único de
   CUEVA-005 con el procedimiento de activación y preflight de esa entrega.
   El job de rutinas y comunicados es independiente.

## Detención y reversión

Tomar `pg_advisory_xact_lock(903004001)` dentro de la transacción y configurar
`enabled=false`, `only_student_id=null`, `allow_all=false` en el singleton.
La reserva y el control previo al envío quedan cerrados para esta fuente.
Revisar intentos ya iniciados y conservar el registro. Si se revierte la app,
apagar primero esta opción y conservar la migración y el historial. Si se
necesita detener todos los recordatorios financieros, usar la operación
`stop` del job existente descrita en CUEVA-005.

## Reproducción en CI

La matriz `fresh` reinicia su propia base descartable y ejecuta
`node --experimental-strip-types tests/e2e/first-due-reminders.integration.mjs`
con las credenciales efímeras del stack de ensayo. Verifica la zona horaria,
aislamiento de la bandeja, envíos concurrentes, reintento, tres canales con
transportes de prueba, ausencia de mutaciones financieras y cambios posteriores
a la reserva en fecha, comprobante y saldo.
