-- ==========================================================
-- Migración 023 — correos de pagos y despidos, centro de correos y
-- disponibilidad temprana del registro.
--
-- ALTER TYPE queda fuera de BEGIN: el valor nuevo no se puede usar en la
-- misma transacción que lo crea. Idempotente. Aplica sobre una base 001–022.
-- La 022 ya agregó referencia_id y adjuntos; aquí se completan las columnas
-- de trazabilidad y se siembran la clase, los métodos, el menú y los permisos.
-- ==========================================================

ALTER TYPE tipo_notificacion ADD VALUE IF NOT EXISTS 'RECIBO_PAGO';
ALTER TYPE tipo_notificacion ADD VALUE IF NOT EXISTS 'DESPIDO';

BEGIN;

ALTER TABLE notificacion_correo
  ADD COLUMN IF NOT EXISTS referencia_tipo varchar(30),
  ADD COLUMN IF NOT EXISTS referencia_id uuid,
  ADD COLUMN IF NOT EXISTS periodo_id uuid REFERENCES periodo_nomina(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS persona_id uuid REFERENCES persona(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS proximo_intento timestamptz,
  ADD COLUMN IF NOT EXISTS creado_por uuid REFERENCES usuario(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS adjunto_nombre varchar(120),
  ADD COLUMN IF NOT EXISTS adjunto bytea;

CREATE INDEX IF NOT EXISTS idx_notificacion_correo_periodo
  ON notificacion_correo (periodo_id, estado, creado_en);
CREATE INDEX IF NOT EXISTS idx_notificacion_correo_persona
  ON notificacion_correo (persona_id, creado_en DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notificacion_correo_referencia
  ON notificacion_correo (tipo, referencia_id, destinatario)
  WHERE referencia_id IS NOT NULL;

-- El nombre del método es idéntico al método del prototipo del BO: la
-- reflexión lo busca con hasOwnProperty sobre Clase.prototype.
INSERT INTO subsistema (nombre, descripcion, activo)
VALUES ('Payroll', 'Nómina', true)
ON CONFLICT (nombre) DO NOTHING;

INSERT INTO clase (subsistema_id, nombre, descripcion, activo)
SELECT s.id, 'Correo', 'Centro de correos de nómina', true
  FROM subsistema s
 WHERE s.nombre = 'Payroll'
ON CONFLICT DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion, activo)
SELECT c.id, m.nombre, m.descripcion, true
  FROM clase c
  CROSS JOIN (
    VALUES
      ('listar', 'Lista paginada de correos con filtros'),
      ('estado', 'Estado del proveedor y del worker sin secretos'),
      ('resumen', 'Conteos por estado y por período'),
      ('procesar', 'Fuerza una pasada del worker'),
      ('reenviar', 'Reencola un correo fallido'),
      ('plantillas', 'Plantillas disponibles'),
      ('vistaPrevia', 'Render de una plantilla con datos de prueba'),
      ('actualizarEmail', 'Actualiza el correo del empleado'),
      ('enviarCorreoDespido', 'Encola el correo de despido')
  ) AS m(nombre, descripcion)
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE s.nombre = 'Payroll' AND c.nombre = 'Correo'
ON CONFLICT DO NOTHING;

-- Solo los perfiles que existen en el seed vivo. La 020 sembró con
-- GerenteRRHH/Publico, que no existen, y RRHH se quedó fuera (ver 021).
INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
  FROM perfil pf
  CROSS JOIN metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE pf.nombre_perfil IN ('Superusuario', 'Administrador', 'RRHH')
   AND s.nombre = 'Payroll' AND c.nombre = 'Correo'
ON CONFLICT DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion, activo)
SELECT c.id, 'verificarDisponibilidad',
       'Disponibilidad de username, cédula y correo antes de registrar', true
  FROM clase c
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE s.nombre = 'Security' AND c.nombre = 'User'
ON CONFLICT DO NOTHING;

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
  FROM perfil pf
  CROSS JOIN metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE pf.nombre_perfil IN ('Superusuario', 'Administrador', 'RRHH')
   AND s.nombre = 'Security' AND c.nombre = 'User'
   AND m.nombre = 'verificarDisponibilidad'
ON CONFLICT DO NOTHING;

INSERT INTO opcion (subsistema_id, nombre, descripcion, orden, activo)
SELECT s.id, 'Correos', 'Centro de correos de recibos y despidos', 14, true
  FROM subsistema s
 WHERE s.nombre = 'Payroll'
ON CONFLICT (subsistema_id, nombre) DO NOTHING;

INSERT INTO permiso_opcion (perfil_id, opcion_id)
SELECT pf.id, o.id
  FROM perfil pf
  CROSS JOIN opcion o
  JOIN subsistema s ON s.id = o.subsistema_id
 WHERE pf.nombre_perfil IN ('Superusuario', 'Administrador', 'RRHH')
   AND s.nombre = 'Payroll' AND o.nombre = 'Correos'
ON CONFLICT DO NOTHING;

COMMIT;
