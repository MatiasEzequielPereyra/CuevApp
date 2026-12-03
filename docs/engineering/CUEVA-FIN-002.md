# CUEVA-FIN-002 · Transferencia y comprobantes

Desde Mi cuenta el administrador configura titular, alias, CBU o CVU, entidad
opcional y disponibilidad. Cada guardado inserta una versión privada con
actor y fecha, con una comparación de versión bajo lock. El esquema nace vacío.
Con la opción habilitada, el portal muestra Pagar sobre el saldo u oferta vigente
de FIN-001. La lectura de la propuesta no abre una cuota.

La opción Mercado Pago abre su sitio oficial. La transferencia se autoriza
en la aplicación elegida con los datos que la persona copió. La integración
no procesa dinero ni aplica una comisión de procesamiento. Se usa el sitio
oficial porque la documentación pública revisada no acredita un mecanismo
estable para precargar una transferencia personal desde una PWA.
[Mercado Pago Argentina](https://www.mercadopago.com.ar/) ·
[Identificación de cuentas y alias](https://www.bcra.gob.ar/alias-cvu-2/).

El recorrido guarda por cuenta una referencia temporal a la cuota, el importe
y la versión receptora, por dos horas. CUEVA consulta esos datos nuevamente al
abrir, iniciar o recuperar el recorrido. Cancelar elimina esa referencia.
Los comprobantes se previsualizan y requieren confirmación explícita. La
apertura, reserva de carga, hash, validación binaria, Storage privado y
aprobación conservan sus controles existentes.

## Dispositivos

- **Cualquier navegador**. Volver a Mi Membresía y adjuntar JPG, PNG o PDF
  desde Archivos o Galería. La visualización PDF depende del visor del navegador,
  con un acceso para abrir el archivo local si el visor integrado no aparece.
- **Android**. En una PWA instalada y compatible, el manifiesto ofrece recibir
  un archivo multipart. El service worker toma un único archivo de hasta 10 MB.
  La cuota y la sesión se revalidan al recibir y al recuperar. El borrador
  permanece en memoria por hasta dos minutos y se descarta al consumirlo o si
  termina el service worker. Con sesión vencida o un cambio de contexto se usa el
  selector. [Web Share Target en Chrome](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target).
- **iPhone y Safari**. Usar el selector. La disponibilidad de Compartir desde
  Safari no prueba que la PWA pueda recibir archivos del menú del sistema.
  [Web Share en WebKit](https://webkit.org/blog/13708/allowing-web-share-on-third-party-sites/).

### Aceptación física pendiente

En una instalación de prueba con datos sintéticos, instalar CUEVA en Android
Chrome e iOS Safari. Consultar una cuota y probar los botones de copia, cerrar
la PWA y volver. En Android, compartir un archivo desde Archivos y luego desde
la pantalla de comprobante si se dispone de una transferencia autorizada.
Comprobar que CUEVA abre la vista previa con el nombre y cuota apropiados
y que esperar o cancelar no agrega una presentación. En iOS, guardar un
archivo y completar el recorrido desde el selector. Repetir con sesión
vencida, cambio de cuenta y cambio del importe o de la versión receptora.
La prueba HTTP, Playwright y la ejecución del service worker con entradas
sintéticas no prueban los menús del sistema ni la apertura de la app bancaria.

## Publicación

Verificar FIN-001 y aplicar `20261202190000_cueva_transfer_destination.sql`
con autorización operativa. El despliegue previo al SQL conserva el flujo de
comprobantes y oculta la configuración y Pagar. Tras aplicar, confirmar
las denegaciones de acceso con datos sintéticos en un entorno aislado y
habilitar solamente con datos verificados por el administrador. Deshabilitar
desde Mi cuenta para retirar Pagar. Los pagos, comprobantes e historial
versionado se conservan. Registrar el SHA, el resultado de CI y la vista previa
en el PR.
