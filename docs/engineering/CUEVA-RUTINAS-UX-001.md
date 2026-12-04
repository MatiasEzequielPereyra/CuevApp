# CUEVA-RUTINAS-UX-001

Mejorar Rutinas del administrador usando Pagos y Vencimientos como referencia
visual. Comenzar desde `origin/main` actualizado en una rama aislada. Revisar
los PR de rutinas abiertos antes de tocar archivos en común.

- Dar apariencia de botón a las acciones principales, secundarias y de
  navegación. Reservar el control principal para la acción más importante.
  Mantener enlaces para navegar y botones para operar.
- Agregar **Eliminar rutina** con una única confirmación que identifique al
  alumno y explique el efecto. Al confirmar, retirar la rutina activa completa,
  incluido el borrador y la versión publicada. El alumno deja de verla y el
  administrador puede crear otra desde cero.
- Conservar los registros de entrenamiento, las plantillas, el catálogo y la
  auditoría de publicaciones. Resolver el retiro en el servidor con los permisos
  existentes. Una escritura tardía o un reintento no debe restaurar la rutina.

Validar Cancelar, eliminación de borrador, eliminación de rutina publicada con
borrador, recreación, permisos y concurrencia. Revisar móvil, escritorio, teclado
y foco. Entregar el PR en REVIEW con pruebas, capturas y el orden de publicación
si hay una migración.
