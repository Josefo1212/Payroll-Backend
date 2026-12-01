# MEMORY.md — Sistema de Nómina

Memoria del proyecto entre sessiones. Es un **snapshot corto** (≈50 líneas).
Las reglas permanentes viven en otro lado (ver abajo), no acá. Al convertirse
algo en regla permanente, se mueve a su documento y se quita de este archivo.

## Estado actual

- Node.js + Express + `pg` sobre PostgreSQL (Neon). Monolito, un solo punto
  de entrada al negocio (`POST /api/execute` → `Security.executeMethod`).
- **Fase 0 (Bootstrap + Sesión) hecha**: `src/index.js`, `src/app.js`,
  `src/config/database.js` (Pool), `src/database/Database.js`
  (`query`/`transaction`), `POST /api/login`, `GET /api/me` (protegido) y
  `POST /api/logout`. CORS con credenciales y cookie de sesión `httpOnly`.
- `db/init.sql` es el **esquema base** (v8, 27 tablas, snake_case, **sin
  número**): se corre una vez sobre una base vacía. Los cambios posteriores
  van en `db/migrations/NNN_nombre.sql` (número primero). `uuid` en
  transaccionales y `persona`/`user`/`refresh_token`; `serial` en las
  maestras; tabla `refresh_token` para JWT con rotación (adicional a
  `express-session`). `db/schema.dbml` refleja `init.sql` + migraciones.
- `db/seed-seguridad.sql` siembra subsistemas/clases/métodos, los profiles
  (`Publico`, `Empleado`, `GerenteRRHH`, `Administrador`, `Superuser`) y
  sus permissions; `db/seed-user-prueba.sql` crea `admin_prueba`
  (`Password123`, bcrypt) ligado a los cuatro profiles para probar permissions.
- Validado end-to-end en Neon: 27 tablas, 18 enums, login real que devuelve
  `userID` UUID, sesión, menú por permissions y logout.
- El login usa `bcrypt.compare` con bloqueo por intentos; `Security.js`
  resuelve permissions en memoria y despacha por reflexión; los BO viven en
  `src/bo/Session/` (`Session.js`) y `src/bo/Security/` (`Menu.js`, `Admin.js`,
  `User.js`); `User` registra Persona + Usuario.
- **Spec 002 implementada y verificada** (T1–T14): T11/T12/T13 corren con
  `node tools/t11r.mjs`, `t12.mjs` y `t13f.mjs`.
- **Spec 003 implementada y verificada**: `POST /execute` (protegido) delega
  en `Security.executeMethod`; se prueba con `node tools/t003_execute.mjs`.
- **La sesión está separada de la seguridad**: subsistema `Session` (clase
  `Session`) y subsistema `Security` (clases `Menu`, `Admin`, `User`). La
  llave del mapa es `Session_Session_<metodo>_<perfilId>` para la sesión.
- **Servicios**: `src/services/PasswordService.js`,
  `src/services/PermissionKeyService.js` y `src/services/TokenService.js`
  (JWT con `jose`: firma/verifica access HS256, genera/hashea refresh).
- **Comentarios quitados de `src/**`**; `pnpm test` 62/62.
- **Spec 004 (JWT) en implementación**: access token en cookie `httpOnly`
  (`access_token`), refresh rotativo por familia (`refresh_token`), ruta
  propia `POST /api/refresh`, guard del access en `Security.executeMethod`,
  `Session.login` emite tokens y `logout` revoca la familia. Clase `Token`
  (método `refresh`) sembrada en `db/seed-seguridad.sql` con permiso
  `Publico`. T1–T5 hechas; faltan T6–T8.

## Próximo

- **Front (Fase 5)** — las dos pantallas de administración (perfil ↔ método y
  perfil ↔ opción) contra los métodos de `Security/Admin`, y el endpoint de
  options/menú desde `PermissionOptionMap`.
- Migrar `queries.yaml` a los BO.

## Pendientes menores

- Migrar `src/queries/queries.yaml` a consultas dentro de los BO.
- Aplicar `db/init.sql` en Neon: **borrón y cuenta nueva en un branch nuevo**
  (backup de `main` intacto), luego actualizar `DATABASE_URL` en `.env`.

## Dónde vive cada cosa

| Tema | Documento |
|---|---|
| Arquitectura, stack, convenciones, decisiones y aprendizajes | `AGENTS.md` |
| Constitución SDD | `docs/constitution.md` |
| Specs / planes / tareas | `specs/NNN-*/` |
| Historia fase por fase | `docs/bitacora.md` |
| Seguridad, login, `/execute` y permissions | skill `payroll-seguridad` |
| Cálculo de nómina, ley, préstamos y dinero | skill `payroll-dominio` |
| Migraciones, tipos y consultas desde Node | skill `payroll-postgres-neon` |
| Componentes, signals, menú y fetch | skill `payroll-frontend` |

- **Spec 005 (profiles)**: Eliminado perfil "Público" genérico. `Menu/getOptions` sigue en `/execute` con excepción anónima explícita. `perfil` reiniciado con IDs 1-4 (Superuser, Administrador, GerenteRRHH, Empleado). Añadido `Security/User/listarPerfiles` para desacoplar formulario de registro.
- **Spec 006 (registro completo)**: `Security/User/registrar` ahora acepta bloque opcional `laboral` y crea `contrato` + `contrato_salario` en misma transacción (retrocompatible).
- **Tests**: 62/62 OK.

- **Spec 007 (listar positions)**: Añadido `Security/User/listarCargos`. Permisos para listar positions y registrar solo Superuser y RRHH (Administrador sin permiso para registrar). Cargos sembrados (Gerente de RRHH, Contador, Analista de Nómina, Asistente Administrativo). Registro con bloque `laboral` crea contrato/contrato_salario.

- **Subsistema `Payroll` implementado (2026-11-08)**: 8 BO en `src/bo/Payroll/` (`Cargo`, `Hours`, `Affiliation`, `Concept`, `Novelty`, `Loan`, `Period`, `Receipt`), `PayrollCalculator` con `decimal.js` (240 h/mes, extra ×1.5, prorrateo por frecuencia, cuotas con interés simple plano), `queries.yaml` (64 consultas), `db/migrations/004_payroll.sql` (registro_horas, `position.valor_hora_base`, 12 conceptos, aportes de ley, 8 clases, 33 métodos, permissions y menú) y `005_list_people.sql` (`Security/User/listarPersonas`). Tests del calculador: **69/69**.
- **004 y 005 aplicadas en Neon (2026-11-08)** sobre el branch de desarrollo: `registro_horas`, 12 conceptos, 4 tipos y 4 parámetros de aporte, subsistema Payroll (8 clases, 33 métodos), 103 permissions de método y 8 options de menú; `Security/User/listarPersonas` con permissions. Se corrigió un cast en 004 (`tope_base`/`piso_base` NULL de `VALUES` → `numeric(12,2)`). Re-ejecutadas: idempotentes (0 filas). `pnpm test` **69/69** y `payroll_e2e.mjs` **50/50 → PAYROLL E2E OK**. Diagrama `archify` refrescado con Payroll; falta refrescar el grafo `graphify`.
- **Spec 009 (permissions de método por perfil) implementada (2026-11-08)**: `Security/Admin` suma `listarMetodos`, `listarPermisosMetodo`, `asignarPermisoMetodo` y `quitarPermisoMetodo` (solo `Superuser`); migración `006_method_permissions.sql` con la opción de menú `Permisos` exclusiva de `Superuser`. La escritura va a `permiso_metodo` y luego al mapa con `security.setPermissionMethod` (en caliente, sin reiniciar); guarda anti-bloqueo 409 para los cinco métodos críticos. `pnpm test` **80/80** y `permissions_e2e.mjs` **38/38 → PERMISOS E2E OK**. Diagrama `archify` y grafo `graphify` refrescados.
- **Opciones de Security completadas (2026-11-08)**: migración `007_security_options.sql`; la base viva tenía `registrar`/`Usuarios`/`Perfiles` sin grants. Quedaron `registrar` → Superuser/RRHH, `Usuarios` → Superuser/Administrador/RRHH, `Perfiles` → Superuser/Administrador, `Permisos` → Superuser.
- **Spec 010 (administración de profiles) implementada (2026-11-08)**: `Security/Admin` suma `listarPerfilesAdmin` (Superuser y Administrador), `crearPerfil`, `editarPerfil` y `cambiarEstadoPerfil` (solo Superuser); `Security/User` suma `establecerPerfilesUsuario` (solo Superuser), que reemplaza el conjunto de profiles en una transacción, y `listarPerfilesUsuario` (Superuser y Administrador) para leer el conjunto actual. Migraciones `008_profiles.sql` y `009_list_user_profiles.sql` (6 métodos + permissions, sin cambio de esquema). Perfil nuevo con 6 permissions base de sesión. Guardas: escalada de privilegios (`403`) y anti-bloqueo de `Superuser` (`409`). `pnpm test` **102/102** y `profiles_e2e.mjs` **43/43 → PERFILES E2E OK**. Diagrama `archify` y grafo `graphify` refrescados.
- **Spec 011 (administración de options de menú) implementada (2026-11-09)**: `Security/Admin` suma `listarSubsistemas`, `listarOpciones`, `crearOpcion`, `editarOpcion`, `cambiarEstadoOpcion`, `listarPermisosOpcion`, `asignarPermisoOpcion` y `quitarPermisoOpcion` (solo Superuser); migraciones `010_profile_options.sql` (7 métodos, permissions y opción `Opciones`) y `011_list_subsystems.sql`. `listarOpciones` trae `subsistemaId`, `profiles` y `protegida`; las mutaciones recargan el mapa en caliente. `crearPerfil` acepta `perfilPlantillaId` y clona métodos y options de la plantilla. Guardas `OPCIONES_CRITICAS` y `METODOS_CRITICOS` (`409`). `pnpm test` **133/133** y `options_e2e.mjs` **62/62 → OPCIONES E2E OK**. Diagrama `archify` y grafo `graphify` refrescados.
- **Pendiente de la 010**: administrar `permiso_opcion` (qué options ve un perfil) quedó fuera de alcance; lo cubre la spec 011.
- **Horas extras implementadas (2026-11-10)**: `Payroll/Hours` suma `registrarExtra` (upsert que suma sobre `registro_horas.horas_extra` del día), `listarExtrasPorPeriodo` (solo filas con `horas_extra > 0`) y `quitarExtra` (pone la extra en 0 y solo borra la fila si no hay horas normales). Migración `012_overtime.sql` (solo datos, idempotente): tres métodos, permissions y opción `Overtime` (Payroll, orden 9) para `Superuser`; la `013_hr_overtime.sql` los extiende a `RRHH`/`GerenteRRHH`. La pantalla `Horas` de RRHH no cambia. Front: `OvertimePage` en `/payroll/horas-extras`, con guard por nombre de perfil. `pnpm test` **149/149** y `overtime_e2e.mjs` **45/45 → HORAS EXTRAS E2E OK**.
- **Menú por perfil activo (2026-11-10)**: `Security/Menu/getOptions(perfilId)` valida que el perfil pertenezca a la sesión (`403` si no) y devuelve solo sus options; sin argumento mantiene la unión de profiles. El front (`menuStore`, `SidebarNav`) pide el menú con `user.activeProfile.id`, cachea por perfil y dejó de filtrar por rol: `Superuser`/`Administrador` comparten `superuser` y `RRHH`/`GerenteRRHH` comparten `rrhh`. Verificado en navegador con `admin_prueba`: Empleado solo ve `MisRecibos`; RRHH ve Nómina + `Overtime` y en Seguridad solo `Registrar personas` y `Usuarios`; Administrador no ve `Overtime`; Superuser ve todo.
- **Spec 012 (pre-nómina) implementada (2026-11-15)**: `Payroll/PrePayroll` con `generar`, `ver`, `guardar`, `eliminar` y `confirmar`; migración `014_pre_payroll.sql` (tablas `pre_payroll`, `pre_payroll_recibo`, `pre_payroll_detalle` + enum `origen_linea`), `db/schema.dbml` v10 (31 tablas), permissions y opción `PrePayroll` solo para `RRHH`/`Superuser`. `PayrollWriter` (`src/bo/Payroll/PayrollWriter.js`) comparte cálculo y escritura con `Period.procesar`, que ahora responde `409` si hay borrador. Un borrador por período; se borra al confirmar. `pnpm test` **202/202** y `pre_payroll_e2e.mjs` **143/143 → PRE NOMINA E2E OK**. Diagrama `archify` refrescado (validate 9/9, visual-check OK en 1440×900/1600×1000/1920×1080/2048×1320).
- **Datos de prueba para el front (2026-11-15)**: `db/seed-datos-prueba.sql` (idempotente, solo desarrollo) siembra 12 personas con contrato (SALARIO_FIJO y POR_HORA; semanal, quincenal y mensual), cuentas bancarias, afiliaciones de ley, conceptos recurrentes, horas normales y extras, 8 novelties (APROBADA/PENDIENTE/RECHAZADA), 4 préstamos (uno SOLICITADO) y 13 períodos; crea cuatro users con clave `Password123` (`luis_gomez`, `pedro_hernandez`, `carmen_diaz` como `Empleado`; `rosa_vargas` como `Empleado` + `RRHH`). `scripts/manual/demo_periods.mjs --yes` usa los BO reales para dejar "Semana 1 de octubre" PAGADO, las quincenas sep-oct y "Septiembre 2026" PROCESADO, y la pre-nómina de "Quincena 1 de noviembre 2026" en borrador. `pnpm test` 202/202.
- **Préstamos con aprobación (2026-11-16)**: `Loan.crear` deja el préstamo en `SOLICITADO`; `aprobar`/`rechazar` (RRHH, GerenteRRHH, Administrador, Superuser) validan estado, contrato vigente y prohíben la auto-aprobación. La nómina solo descuenta cuotas de préstamos `ACTIVO` (`findCuotasPendientesPorPersona`). Migración `015_loan_approval.sql`.
- **Auditoría de seguridad implementada (2026-11-16)**: sesión persistida en PostgreSQL (`015_session.sql`, `src/database/SessionStore.js`, tabla `session`; `db/schema.dbml` v11, 32 tablas), orígenes unificados en `src/config/http.js` (CORS + `verificarOrigen` global con 403), límite por IP de fallos de login (`src/middlewares/rateLimit.js`, 429 + `Retry-After`), `helmet` explícito con CSP `default-src 'none'`, `no-store` global, 404/400/413 en JSON, validación completa en `Security/User/registrar`, y `cambiarClave` que rechaza reutilizar la clave y revoca todos los refresh tokens. `pnpm audit --prod` sin vulnerabilidades (overrides `body-parser 2.4.0`/`qs 6.17.1` en `pnpm-workspace.yaml`). `pnpm test` **228/228**. Detalle y riesgos residuales en `docs/auditoria-seguridad.md`. El `pre_payroll_e2e.mjs` ya no corre en el branch de desarrollo con el seed de demo (contratos sin fecha de fin); necesita un branch limpio.
- **Topes de texto y datos mínimos (2026-11-16)**: `src/services/TextService.js` (`requerido`/`opcional`, con `trim` y máximo) valida los textos libres de `Payroll` (`observacion`, `descripcion`, `referencia_pago`, `nro_afiliacion`) y `laboral.motivo`, devolviendo `400` con el campo y el máximo en vez del `22001`/500 de PostgreSQL. `Security/User/registrar` reutiliza el mismo servicio. `findAllPersonas` dejó de devolver `email` y `monto_salario` (el front no los usa). En el front, `src/constants/inputLimits.ts` replica los `varchar` y los `Input`/`PasswordInput` aplican `maxLength` en registro, login, perfil, ajustes, solicitudes, departamentos, conceptos, novelties, horas, extras, afiliaciones, períodos y pre-nómina. `pnpm test` **235/235** y `tsc --noEmit` limpio.
- **Spec 013 (resumen de nómina) implementada (2026-11-19)**: `Payroll/Period` suma `resumen(periodoId)` y `listarConTotales()`; el aporte patronal sale de `detalle_recibo` y se reporta aparte del neto. Migración `016_payroll_summary.sql` (solo datos) con permissions para RRHH, GerenteRRHH, Administrador y Superuser. `pnpm test` **250/250** y `summary_e2e.mjs` **17/17 → RESUMEN E2E OK** contra un período procesado real.
- **Spec 014 (PDF del recibo) implementada (2026-11-19)**: `Payroll/Receipt.generarPdf(reciboId)` arma el PDF con `pdfkit` (`src/services/ReceiptPdfService.js`) y devuelve `{ nombreArchivo, mimeType, tamanioBytes, contenidoBase64 }` por `/execute`. Gestores descargan cualquier recibo; `Empleado` solo el suyo (`403` en el BO, no en el mapa). Migración `017_receipt_pdf.sql` (solo datos, cinco profiles). `pnpm test` **256/256** y `pdf_recibo_e2e.mjs` **20/20 → PDF RECIBO E2E OK**. Sin cambio de esquema.
- **Spec 015 (registro de personas y terminations) implementada (2026-11-19)**: BO `Payroll/Employee` (`listar`, `ver`, `despedir`, `listarDespidos`, `listarMotivos`), tabla `termination` + enum `motivo_termination` (migración `018_terminations.sql`, aplicada en Neon), options `Personas` (11) y `Despidos` (12) solo RRHH/Superuser. `despedir` es transaccional: contrato `FINALIZADO`, persona `INACTIVO`, user inactivo, refresh tokens revocados y sessiones borradas. `findContratosVigentesPorFrecuencia` incluye `FINALIZADO` con `fecha_fin` en el período; `sueldoPeriodoProporcional` prorratea el fijo por días. `db/schema.dbml` v12 (33 tablas). `pnpm test` **271/271** y `terminations_e2e.mjs` **45/45 → DESPIDOS E2E OK**. Diagrama `archify` refrescado; falta refrescar `graphify`.
- **Opción Reportes (2026-11-20)**: migración de datos `019_reports_option.sql` aplicada en Neon: `Payroll/Reportes` (orden 13) para RRHH y Superuser, sin métodos nuevos. El front expone `/payroll/reportes` con resumen final, resumen por empleado y PDF por recibo; `pnpm e2e:reportes` 12/12. Tras sembrar en caliente se llamó `Security/Admin/reloadPermissions`.
- **Más períodos y `admin_prueba` como empleado (2026-11-20)**: el seed idempotente pasa a 20 períodos (7 nuevos: 4 semanales, 2 quincenales y `Diciembre 2026`), horas de `POR_HORA` hasta dic-2026 y alta laboral de `admin_prueba` (contrato quincenal `SALARIO_FIJO` 15000,00, cuenta, 4 afiliaciones, 1 recurrente y 1 novelty). El demo procesa los nuevos y mueve su borrador a `Semana 4 de noviembre 2026`; `admin_prueba` tiene 2 recibos, PDF propio y `MisRecibos` con el perfil `Empleado`. Sin esquema/BO/permissions nuevos. `pnpm test` 271/271, `more_payrolls_e2e.mjs` 22/22 y seed+demo repetibles.
- **Spec 017 (recuperación de contraseña) implementada (2026-11-22)**: BO `Session/Recovery` con `solicitar`, `verificar` y `restablecer`, todos públicos por lista blanca explícita en `Security.executeMethod`. Token de 32 bytes en base64url; solo su SHA-256 hex se guarda en `recuperacion_clave`, con vencimiento de 30 min, un solo uso e invalidación de los enlaces anteriores. `solicitar` responde siempre lo mismo (sin enumeración) y limita a 3 peticiones por email/IP en 60 min (`intento_recuperacion`); el destino sale de `persona.email`. `restablecer` es transaccional: cambia el hash, limpia bloqueo, revoca refresh tokens, borra sessiones y borra las cookies de token. Migración `020_password_recovery.sql` (3 tablas nuevas, 2 enums, clase y 3 métodos con permissions a los 5 profiles) y `db/schema.dbml` v13 (36 tablas). Outbox `notificacion_email` con estados `PENDIENTE/ENVIANDO/ENVIADO/FALLIDO`; la escribe el BO y la envía `scripts/envio-emails.mjs` (`pnpm emails`) con `--simular`, proveedor `falso` por defecto o `http` con `CORREO_API_URL`/`CORREO_API_KEY`, sin SMTP. `pnpm test` **281/281**. Diagrama `archify` refrescado (validate 9/9, visual-check OK en 1440×900, 1600×1000, 1920×1080 y 2048×1320). **Aplicada en Neon** el 2026-11-22 sobre el endpoint de desarrollo (`ep-rough-pine-...`, 33 → 36 tablas): la 020 creó 3 tablas, 2 enums, la clase `Recovery` y sus 3 métodos; la 021 corrigió los permissions de `RRHH`, que la 020 había sembrado con el nombre inexistente `GerenteRRHH`. E2E real **12/12** con user desechable (solicitar → outbox → `--simular` → verificar → restablecer → revocación) y limpieza verificada. Falta refrescar `graphify`.
- **Rama `aviso-colectivo-opt-in` sobre `master` del socio (2026-11-29):**
  aviso colectivo opt-in en `despedir`/`pagar`, filtros `RECUPERACION` y
  `AVISO` en `Email.listar`, migración `025_emails_aviso_reclamo.sql` e
  índice de reclamo. `pnpm test` **348/348**; `listar` real responde `200`
  para ambos filtros. Falta aplicar 022→025 en Neon, recargar permissions y
  mergear la rama: sin el merge el aviso colectivo sigue siendo por defecto.
  Los commits propios anteriores están en `backup/cambios-user`.
- **Redacción de emails portada de la rama antigua (2026-11-29):** las
  plantillas traducen motivos y métodos de pago, fechas `dd/mm/aaaa` y montos
  `es-VE`; el termination usa el asunto `Notificación de culminación laboral`.
  Los avisos colectivos distinguen al destinatario del empleado despedido.
  `pnpm test` **350/350**.
- **Verificación SMTP real (2026-11-29):** llamada directa al servicio con la
  configuración del `.env`: Gmail aceptó el mensaje y devolvió
  `Message-ID <f1e20155-d153-985e-5642-816bfbd72c58@gmail.com>`;
  `estado` = `smtp`/`configurado: true`. `enviarPrueba` por `/execute` da `403`
  porque la BD de desarrollo aún no tiene las migraciones 023/024 (método sin
  permiso); no es un fallo del envío.
- **E2E de un solo email (2026-11-29):** persona desechable despedida sin
  bandera → exactamente una fila `DESPIDO` en la outbox, dirigida a esa
  persona, y `avisoColectivo` en ceros. Datos limpiados y verificados.
- **El front queda pendiente:** commit local `39c6ce3` sin subir (push 403 y
  SSH sin clave). No se tocó el trabajo sin commitear del user.
- **Logger global (2026-11-30):** `src/services/Logger.js` escribe `Logs/SystemLogs.txt` con cinco campos separados por `|`: `fecha|nivel|modulo|mensaje|detalle` (detalle vacío al final si no hay; `|` interno escapado como `\|`). `src/services/ConsoleBridge.js` envuelve `console.log/info/debug/warn/error` y se importa primero en `src/index.js`, así que el log de arranque también se guarda y el módulo se infiere del stack. `LOG_FILE` sobrescribe la ruta; `Logger` conserva la consola original para evitar recursión. Las líneas viejas del archivo se convirtieron al formato nuevo. `pnpm test` **368/368**. Arranque real con `LOG_FILE` temporal: `Server is running on port 3125` quedó en el archivo con el formato nuevo.
- **Administración de positions (2026-11-30):** `Payroll/Cargo` suma `listarCargosAdmin`, `crearCargo`, `editarCargo` y `cambiarEstadoCargo`. Solo `Superuser` muta; `Administrador` lista el catálogo completo y `RRHH` conserva `listarCargosTarifa`. Migración `026_admin_positions.sql` recuperada de lo ya aplicado en Neon (métodos 190–193), con `DELETE` explícito de permissions de mutación para no-Superuser; verificada dos veces con `ROLLBACK`. Sin esquema ni menú nuevos. `pnpm test` **368/368** y E2E real **24/24** con position temporal limpiado. Front: `CargoService` + `PositionsPage` con guard por `hasProfile(user, 'Superuser')`; `pnpm build` OK y `pnpm test` **93/93**. Diagrama `archify` refrescado; `graphify` pendiente.
