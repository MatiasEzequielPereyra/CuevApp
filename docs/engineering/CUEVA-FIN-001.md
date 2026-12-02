# CUEVA-FIN-001 — renovación mensual individual

Estado: **Candidato de integración; pendiente de CI exacta y auditoría final. Activación alojada separada.**
Base verificada: `2a8880f46046255b05bf65b93002dfbca650d93e`. El encargo posterior reemplaza la fecha fija de alta,
los períodos manuales y las alertas V1 -5/-1 para el nuevo modelo.
No se modifican fuentes históricas protegidas.

## Decisión y primera entrega

El pago completo confirmado (no el envío del comprobante) habilita un mes.
Usar fecha real de pago validada por admin, distinta de registro y presentación.
Si renueva anticipadamente o en la fecha de vencimiento, sumar un mes desde el
vencimiento anterior, conservando el día ancla. Si renueva tarde, iniciar desde
la fecha efectiva del pago; día ancla nuevo. Fechas civiles Buenos Aires,
sin 30 días fijos ni deriva por febrero. El vencimiento marca el límite de
vigencia y se informa ese día; al día siguiente se comunica vencida si no renovó.
Pago parcial conserva saldo y no extiende. Una presentación pendiente no
acredita dinero, pero suspende recordatorios de impago mientras se revisa.
No acumular automáticamente meses sin asistencia. Inactivo no genera nuevas
cuotas ni avisos; conserva datos y obligaciones anteriores.

FIN-001A agrega dos funciones privadas puras, sin acceso API ni efectos.
Reutiliza monthly_due_date y cubre casos de calendario y selección de los tres
eventos. No genera cuotas, no calcula saldo, no activa envío ni toca pagos.
El parámetro de saldo debe proceder del motor financiero, no del cliente;
el de pago debe proceder de la transición confirmada de saldo positivo a cero
bajo el lock existente. Los helpers no son comprobación de permisos ni de
idempotencia de una operación real.

## Bloqueos de integración de producto verificados en main

| Contrato existente | Cambio requerido |
| --- | --- |
| cueva_periods UNIQUE(student_id,month); precio congelado | Identidad estable de renovación separada del mes calendario; no eliminar la restricción ni reusar períodos históricos a ciegas. |
| cueva_private.billing_write / billing_write_guarded | Crear primera oferta/renovación de forma idempotente y activar vigencia solo al confirmar el saldo total; usar lock y actor reales. Efectivo y comprobantes comparten transición. |
| cueva_receipt_reserve / submit / review, period_id obligatorio | Permitir obtener la cuota correspondiente mediante sesión propia; conservar reservas, validación de archivos, propiedad, revisión y trazabilidad. |
| cueva_membership_snapshot, cueva_receipt_periods, cueva_billing_snapshot | Proyectar vigencia actual, siguiente renovación, deuda histórica y estado de comprobante sin dependencia del mes calendario. |
| Inicio / Alumnos / Mi Membresía / Pagos | Sustituir indicadores de mes actual por vigencia y próxima cuota, conservar historial, mostrar errores reales y acciones pertinentes. |
| guard_notification_period (20261112170000) y proveedor-start | El guard actual rechaza fecha de vencimiento o pasada. Adaptar scheduler, guard y mensajes a -3/0/+1, validar saldo de renovación y comprobante pendiente en transacción, conservar evidencia anterior y deduplicar por renovación y evento. |
| Auditoría de vencimientos y anulaciones | Definir corrección de vigencia auditada; anular el pago que cerró la cuota debe recalcular cobertura de forma trazable sin duplicar cobros ni destruir renovaciones posteriores. |

## Secuencia segura siguiente

1. Inventario alojado de solo lectura (sin PII) con autorización y proyecto
   verificado: precios, períodos, saldos, anulaciones, vencimientos y
   comprobantes pendientes. Clasificar casos ambiguos para revisión admin;
   no asumir vigencia por fecha de alta ni por mero archivo adjunto.
2. Diseñar entidad/identidad de ciclo aditiva con relación al ledger existente.
   No crear deuda automática durante backfill. Mantener escritor anterior
   compatible hasta switch explícito. Probar que la actualización de precio
   no cambia ningún importe histórico.
3. Completar operaciones de apertura/renovación, confirmación, anulación y
   corrección bajo el lock financiero existente, autorizaciones de sesión y
   claves idempotentes. No abrir escritura de alumno en ledger. Si una
   operación falla o llega tarde, no duplicar períodos, pagos o vigencias.
4. Ajustar snapshots y UI para la cuota correcta, incluido primer comprobante.
   Mantener historial anterior accesible y no confundir alta administrativa
   con membresía pagada.
5. Integrar alertas con idempotencia y revalidación al enviar. Reprogramar
   solo eventos no procesados, conservar envíos históricos. No habilitar
   Cron/SMTP/Push ni modificar proveedores por este PR.
6. Pruebas de SQL/HTTP/navegador: pagos parciales y exceso, dos confirmaciones
   concurrentes, misma clave misma/distinta entrada, anulación de pago que
   cerró y renovación posterior, primer comprobante de alumno y ajeno
   denegado, saldo y precios históricos, cambio de fecha auditado, inactivo,
   -3/0/+1, comprobante pendiente y duplicados. Fresh, upgrade y
   hosted-compatible, CI del SHA preciso, Preview, y preflight alojado.
7. No activar ni mergear entrega funcional si el deploy automático depende de
   migración alojada no autorizada. Desplegar primero esquema compatible
   con código anterior, luego código compatible y switch auditado, únicamente
   con autorización operativa. Rollback de código sin borrar registros;
   revertir reglas con migración hacia adelante y reconciliación, nunca
   truncar el ledger.

## Evidencia de FIN-001A

Revisión estática del esquema y código; no se ejecutó PostgreSQL local,
CI pendiente. Pruebas pgTAP se ejecutan por el workflow existente
Supabase local migrations (fresh, upgrade, hosted-compatible).
No se modificó la base alojada, no se consultaron registros de alumnos.
No se acredita ningún pago ni se envía ninguna alerta con esta entrega.
La fase completa queda BLOCKED_WITH_EVIDENCE hasta implementar y verificar
los contratos anteriores; no confundir el resultado de helpers con aceptación.

Skills seleccionadas: cueva-architecture, cueva-finance,
cueva-supabase-security, cueva-feature-development, cueva-acceptance-audit,
cueva-release. Fuentes: `.agents/skills/` y código del SHA base.

## FIN-001B1 — Apertura y eventos de liquidación (candidato)

Base de integración: `ed1ff42ccd883f75c7d91a02f4dd60805ff1fa26`. Se conserva la rama de FIN-001.
Se agrega una identidad privada por cuota y predecesor, con una sola raíz y
un solo sucesor por ciclo. No se altera UNIQUE(student_id,month), los
escritores ni los lectores anteriores. La apertura interna usa actor real,
sesión admin o propiedad de alumno, alumno activo, precio vigente congelado,
lock común y predecesor esperado. Repetir el predecesor devuelve la misma
cuota aun después de su pago. Sin precio, historial anterior no conciliado
o colisión mensual no se crea deuda.

Los eventos de liquidación se agregan por triggers bajo la misma transacción
del ledger, solo para períodos explícitamente vinculados. Una cuota parcial
no crea vigencia; el cierre usa la fecha efectiva máxima de sus pagos no
anulados. Las anulaciones reabren el ciclo sin borrar evidencia. Una
reconfirmación con sucesor ya existente conserva el pago, registra revisión
requerida y bloquea nuevas obligaciones; no reescribe períodos posteriores.
El primer acceso a datos históricos aún requiere una transición explícita.

No se expone ninguna RPC nueva a roles API y no hay backfill. Por ello
la UI y el flujo actual siguen sin crear ciclos; los triggers ignoran
todos los períodos históricos no vinculados. Pendiente B2: autorización
de exposición de apertura, integración de comprobantes (incluido período
futuro), lectores compatibles, evitar escrituras manuales incompatibles,
corrección administrativa auditada y resolución explícita de conciliación.
La unicidad mensual se conserva hasta demostrar una estrategia compatible
con los lectores y los datos alojados; una colisión falla de forma segura.
No confundir este incremento con renovación automática disponible al alumno.

Pruebas candidatas: 56 aserciones pgTAP dirigidas, incluyendo permisos,
precio, idempotencia, parcial/exceso, fecha futura, liquidación, anulación,
renovación anticipada y conciliación con sucesor. CI exacta pendiente.
No se ejecutó PostgreSQL local en este entorno ni se realizaron operaciones
alojadas. No avanzar a C/D antes de cerrar B y su auditoría.

## FIN-001B2 — Operaciones de cuotas y vigencia

La migración de operaciones agrega un control privado apagado al instalarse.
La aplicación anterior conserva el lector y escritor calendario durante la
transición. Habilitar el nuevo contrato es una operación separada.

La cotización por sesión propia o administrador autorizado es de solo lectura.
La apertura usa el predecesor devuelto por esa lectura como clave de reintento.
El efectivo abre o recupera la misma cuota dentro de la transacción del ledger.
Comprobantes conserva su reserva y revisión normal asociadas al UUID de cuota,
incluida una cuota de renovación futura. Un registro pendiente y una aprobación
parcial quedan separados de la liquidación.

La restricción original de un período por alumno y mes se conserva para filas
calendario mediante un índice parcial. El repositorio usa UUID para las claves
foráneas y para las escrituras del ledger. Los lectores calendario excluyen filas
de renovación y el nuevo lector las identifica por su UUID. Una cuota abierta
tras un pago efectivo anterior puede compartir mes con su predecesora. La
identidad del sucesor impide duplicar la obligación.

El cambio de vigencia requiere el vencimiento esperado, motivo y operación.
Se agrega evidencia asociada a la liquidación, sin reescribir sus fechas ni
el importe. El nuevo ciclo toma el vencimiento corregido y su día ancla.
Los casos con sucesor ya abierto requieren conciliación antes de corregir.
Las anulaciones conservan la lógica de reapertura y revisión de B1. Una
reposición que reproduce las fechas y el ancla con que se abrió el sucesor
restaura la cobertura mediante otro evento. Si cambia esa base, la apertura
queda en revisión con ciclos y comprobantes visibles.

## FIN-001C — Paneles y primer comprobante

La interfaz se habilita de forma separada con `CUEVA_MEMBERSHIP_RENEWAL_ENABLED=1`.
El control privado decide si se pueden abrir cuotas y corregir vigencias. En
modo de preparación, la aplicación anterior sigue usando la modalidad calendario.
El panel de administración calcula sus indicadores sobre alumnos activos y
vencimientos confirmados. Alumnos enlaza al historial de movimientos y a la
corrección de vigencia en Pagos. La presentación de un comprobante abre la
primera cuota cuando hace falta y luego sigue el flujo de Storage privado.

La prueba `tests/e2e/membership-renewal.integration.mjs` se ejecuta en el
stack aislado fresh. Usa Auth, Storage, Supabase y la interfaz real para la
primera presentación, aprobación parcial, efectivo, reenvío y navegación.

## FIN-001D — Recordatorios de vencimiento

El mismo worker prepara 3, 0 y −1 días sobre la vigencia confirmada de un
ciclo. La ventana de cada aviso termina a medianoche de Buenos Aires. Los
reintentos conocidos conservan su backoff dentro de esa ventana. Si no hubo
una oportunidad elegible ese día, el worker no recupera el aviso en otra fecha.
La clave del evento es cuota liquidada más desfase. Cada canal mantiene su
entrega y cada dispositivo su lease. Una corrección puede actualizar la
fecha de un evento pendiente que todavía no tuvo intentos.

Antes de iniciar el canal se revalida bajo el lock financiero que el
vencimiento sigue vigente, el alumno está activo y habilitado y no existe
un comprobante pendiente en la siguiente cuota. Un comprobante pendiente
libera las reservas de canales que todavía no habían salido. Si se rechaza
dentro del mismo día, el worker puede reclamar la misma entrega con otra
reserva. Mientras sigue pendiente, esas entregas quedan fuera del reclamo
y no ocupan lugares del lote. Los avisos por correo resuelven el destinatario confirmado en el
inicio del proveedor. La cancelación conserva los intentos anteriores.
Un envío que alcanzó el límite de inicio se
concilia con el resultado observado por el proveedor. Una aceptación de
transporte no confirma la entrega al dispositivo o al buzón.

Los avisos calendario siguen por su vía existente para las fichas con
períodos anteriores. Rutinas y comunicados conservan su propio flujo.

## FIN-001E — Transición operativa

Al abrir Pagos para una ficha con períodos históricos se muestra el motivo
de conciliación o la propuesta fechada de incorporación. El administrador
puede incorporar una única cuota que esté pagada por completo, sin
anulaciones, comprobantes pendientes ni cambios de calendario y con fechas
efectivas consistentes. La vista previa calcula la cobertura desde la última
fecha efectiva acreditada. Confirmar comprueba nuevamente esa evidencia
bajo el lock del ledger y adjunta el ciclo al UUID de la cuota existente. La
auditoría privada conserva actor, fecha, cuota, movimientos, importe, vencimiento
anterior y vigencia nueva. Repetir la misma operación devuelve su identificador.

| Evidencia de la ficha | Resultado |
| --- | --- |
| Activa sin período | Primera cuota disponible con el precio vigente cuando se necesite. |
| Un período acreditado y reproducible | Vista previa e incorporación explícita. |
| Sin pagos, saldo parcial o desajuste | Revisión administrativa. |
| Comprobante pendiente | Revisar el comprobante por el flujo existente. |
| Anulación o más de un período | Revisión administrativa del historial. |
| Vencimiento modificado o fecha efectiva ambigua | Revisión administrativa con ficha, movimientos y auditoría. |
| Inactiva | La apertura y los recordatorios quedan excluidos. |

El despliegue inicial deja la interfaz y el control privado apagados. El
worker tolera el esquema anterior y las migraciones instaladas con el
control apagado. El orden de aplicación, con autorización operativa
separada, es el siguiente.

1. Verificar el SHA revisado que sirve la aplicación, el historial alojado y
   el respaldo verificable. Medir huella y filas de períodos, pagos,
   anulaciones, comprobantes y objetos privados antes del cambio. Comparar
   por nombres y contenido cuando los identificadores del historial hospedado
   difieran de Git. Confirmar la unicidad calendario, las referencias por
   UUID y las dependencias de recibos, Auth y notificaciones.
2. Aplicar exclusivamente `20261201130000_cueva_membership_cycle_rules.sql`,
   `20261201160000_cueva_membership_cycles.sql`,
   `20261202121915_cueva_membership_financial_operations.sql`,
   `20261202123909_cueva_membership_expiry_reminders.sql` y
   `20261202124402_cueva_membership_legacy_transition.sql` en ese orden.
   Confirmar que la huella del ledger y Storage coincide, el índice calendario
   sigue aplicando a las filas históricas y todos los ciclos permanecen vacíos.
   La bandera privada debe seguir apagada. Verificar el escritor calendario,
   acceso propio, denegación cruzada y existencia de las RPC nuevas.
3. Con autorización de activación, publicar la versión compatible con
   `CUEVA_MEMBERSHIP_RENEWAL_ENABLED=1` y comprobar que conserva la vista anterior
   hasta habilitar `cueva_private.membership_rollout`. Verificar primero la
   apertura y lectura aisladas y clasificar el padrón. Confirmar incorporaciones
   de a una desde Pagos. Revisar estado e historial en Alumnos y Mi Membresía.
   Dar tratamiento administrativo a las fichas pendientes de conciliación.
4. La activación de envíos requiere identificar alcance y destinatarios de
   la prueba antes de habilitar el control privado. El worker financiero
   actual procesa elegibles del proyecto. Validar correo y Push en un
   entorno aislado o de alcance controlado autorizado. Registrar por
   separado preparación, aceptación, entrega observada y lectura.

Antes de habilitar el control privado se puede volver al código calendario
con las migraciones conservadas. Después de incorporar un ciclo, el rollback
operativo consiste en fijar `paused=true` en la fila única mediante la
operación autorizada, conservando los lectores de ciclos. La pausa impide
abrir, incorporar, corregir vigencias y empezar nuevos envíos de renovación.
Los cambios del control privado se realizan bajo el lock transaccional del
ledger `pg_advisory_xact_lock(903004001)`.
Las obligaciones ya abiertas y sus comprobantes siguen disponibles para
conciliación y los envíos iniciados conservan sus resultados. Conciliar
intentos inciertos antes de reanudar. Las vigencias incorporadas, pagos y
auditorías se mantienen. Un código anterior a FIN-001 omitiría cuotas de
renovación en sus lectores, por lo que la recuperación de código en ese
estado debe conservar el contrato de lectura nuevo.

## Cierre de auditoría — conciliación y reinicio prelaunch

Se agregó una operación administrativa explícita para el primer ciclo en revisión
con saldo cero. El administrador ve la fecha real del pago y la vigencia a
conservar, escribe un motivo y confirma la evidencia con CAS bajo el lock común.
Si ya había cobertura otorgada, se conserva esa cobertura, incluida una corrección
anterior, sin cambiar fechas efectivas de dinero ni los ciclos sucesores. Si nunca
hubo cobertura confirmada, se calcula con la fecha efectiva y predecesor ya conciliado.
La operación agrega un evento de liquidación enlazado al evento en revisión y una
fila de auditoría privada; no crea pagos ni reescribe eventos anteriores. Si hay
saldo o un ciclo anterior sin resolver, no ofrece conciliación. Esta es una decisión
administrativa explícita y no una modificación silenciosa del calendario.
La regresión conserva el camino anterior de reemplazo equivalente y agrega 22
aserciones para la nueva operación, sus permisos, reintento, CAS, integridad y
continuidad de renovaciones. CI pendiente del nuevo HEAD.

El propietario autorizó y se verificó un reinicio financiero único de los datos de
prueba de la instalación alojada: cinco alumnos, cuentas, rutinas, entrenamientos,
precio y comunicados conservados; cero cuotas, pagos, anulaciones y comprobantes
activos. El archivo privado del comprobante y el respaldo lógico privado se
conservaron. La migración operacional alojada del archivo fue
`20261202144204_fin001_prelaunch_financial_test_archive`; no repetir ni copiar
sus datos al repositorio. No se requiere adopción masiva para estos alumnos,
pero se conserva el clasificador y la adopción conservadora como protección para
otros historiales. Antes de activar, verificar de nuevo que no aparecieron períodos
calendario. La activación y migraciones alojadas no forman parte del merge.
