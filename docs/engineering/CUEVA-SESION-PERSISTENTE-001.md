# CUEVA-SESION-PERSISTENTE-001 — Sesión recordada

«Mantener sesión iniciada» viene marcada en un ingreso nuevo y se aplica cuando
Auth acepta las credenciales. Desmarcarla selecciona una cookie temporal, y un
error del formulario conserva esa elección. El formulario hace un POST nativo
y el servidor redirige a la cuenta después de autenticar. Si falla, vuelve al
ingreso con un aviso genérico y sin incluir correo ni contraseña en la URL.
Los campos `username` y `current-password` permiten que el gestor del teléfono
ofrezca guardar y rellenar las credenciales. CUEVA envía la contraseña a Auth
durante el ingreso y la aplicación no la guarda.

## Retención y seguridad

| Ingreso | Retención de cookies de Auth y preferencia |
| --- | --- |
| Casilla marcada | Duración del SDK instalado, 400 días por escritura. Cada renovación válida vuelve a aplicar la duración al conjunto de fragmentos activos y a la preferencia. El navegador puede imponer un límite menor. |
| Casilla desmarcada | Cookies de sesión, sin `Max-Age` ni `Expires`. Conservan esa condición al renovar. La restauración de la sesión del navegador puede recuperar esas cookies incluso después de cerrar la aplicación. |
| Sesión anterior sin preferencia | Se admiten las cookies existentes y se conserva el tratamiento del SDK anterior a este cambio. Un nuevo ingreso aplica la opción elegida en el formulario. |

Las cookies son `HttpOnly`, `SameSite=Lax`, de ruta `/` y `Secure` en producción.
Las eliminaciones del SDK conservan su expiración inmediata. La preferencia
solo decide la retención en el navegador. Supabase conserva su JWT y su
mecanismo de renovación. Las bajas, el cierre de sesión, el cambio de contraseña,
la recuperación y el bloqueo de acceso siguen sometidos a las reglas de Auth y
al gate de la cuenta. [Sesiones de Supabase](https://supabase.com/docs/guides/auth/sessions)
· [Cookies SSR y renovación](https://supabase.com/docs/guides/auth/server-side/advanced-guide)

La PWA inicia en `/cuenta`. `/` conduce a `/ingresar`. Si allí Auth valida la sesión y el perfil propio es
visible bajo la política de acceso vigente, la app redirige a `/cuenta`. Esa página
conserva el enrutamiento por rol y vuelve a autorizar. Recuperación, confirmación
e invitación mantienen sus rutas y condiciones propias. Las rutas privadas
renuevan vía Proxy o su cliente de servidor. Una vista privada abierta también
comprueba la sesión cada cinco minutos mientras está visible y conectada, y al
volver al primer plano o recuperar conexión. El POST del mismo origen usa el
cliente SSR para que Auth renueve cuando corresponde, sin devolver credenciales
a JavaScript. Tras cerrar la app, la renovación vuelve a ocurrir al abrirla.
Los workers con autenticación de servicio quedan fuera del matcher de sesión.

«Cerrar sesión» revoca la sesión actual y limpia las cookies de este dispositivo,
incluidos los fragmentos, la preferencia y el verificador previo. Si Auth falla,
se limpia el dispositivo y el ingreso informa que faltó confirmar la revocación
en el servidor. La revocación explícita de todas las sesiones de la cuenta sigue
disponible por los controles de seguridad existentes.

## Verificación

La prueba de integración se ejecuta en la matriz `fresh` de Supabase local.
Usa un perfil temporal de Chromium que se cierra y reabre sin importar
`storageState` y entra por la ruta del manifiesto. Verifica la renovación en
segundo plano con Auth real, cookies fragmentadas, formulario nativo sin
JavaScript, autorización, cierre de una sesión entre dos navegadores y
revocación global explícita. La ejecución
estándar vuelve exigible la renovación modificando solo el metadato de
expiración que lee el SDK y conserva los tokens genuinos. El modo de prueba
`CUEVA_SESSION_TEST_REAL_EXPIRY=1` requiere un Auth aislado con JWT de hasta
150 segundos y comprueba que Auth rechaza el JWT original por expiración antes
de volver a la aplicación con el refresh válido. En ese modo conviene emitir
JWT que superen el margen de renovación de 90 segundos del SDK.

### Validación en teléfonos físicos

iPhone y Android quedan pendientes. Los perfiles de Playwright verifican el
formulario y el servidor y carecen del gestor de contraseñas del teléfono.

1. Usar un entorno HTTPS de ensayo que permita instalar la PWA y dos cuentas
   sintéticas. Habilitar Contraseñas de iOS o el gestor de Android para el origen.
2. Ingresar con la primera cuenta en ambos teléfonos y aceptar guardar si el
   sistema lo ofrece. Cerrar y reabrir las PWA con la casilla marcada.
   Comprobar la entrada directa. En el aislado, usar un JWT de duración breve y
   verificar que el token se renueva mientras la vista permanece abierta.
3. Cerrar sesión en uno, comprobar que reabre en Ingresar y que el otro sigue
   viendo la cuenta y puede renovar. Repetir en la otra dirección.
4. Guardar la segunda cuenta en el gestor. Volver al ingreso, elegir cada
   correo guardado y comprobar que el sistema rellena la contraseña asociada.
   Repetir un ingreso con la casilla desmarcada. Registrar sistema, versión,
   gestor y resultado sin capturar contraseñas ni cookies.

El permiso para guardar, sugerir o rellenar corresponde al dispositivo.
[Documentación de Password AutoFill de Apple](https://developer.apple.com/documentation/security/enabling-password-autofill-on-an-html-input-element)

La reversión consiste en restaurar el código anterior. Las cookies existentes
conservan sus atributos hasta la próxima escritura. La versión anterior volverá
a aplicar la duración del SDK al renovar, incluso a una sesión iniciada con la
casilla desmarcada. La reversión no requiere cambios de datos ni de configuración
de Auth.
