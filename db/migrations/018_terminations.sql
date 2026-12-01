-- ==========================================================
-- Migración 018 — Registro de personas y terminations
--
-- Agrega:
--   * enum motivo_termination
--   * tabla termination (un termination por contrato)
--   * clase Payroll/Employee con listar, ver, despedir, listarDespidos y
--     listarMotivos
--   * options de menú Personas y Despidos
--
-- El termination es transaccional: cierra el contrato, marca la persona como
-- INACTIVA, desactiva el user, revoca sus refresh tokens y borra sus
-- sessiones. El BO hace todo en una sola transacción; esta migración solo
-- prepara el esquema y los permissions.
--
-- Aplica sobre una base con 001–017. Idempotente.
-- ==========================================================

BEGIN;

-- ----------------------------------------------------------
-- 1. Enum del motivo
-- ----------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'motivo_termination') THEN
    CREATE TYPE motivo_termination AS ENUM (
      'RENUNCIA',
      'DESPIDO_JUSTIFICADO',
      'DESPIDO_INJUSTIFICADO',
      'FIN_DE_CONTRATO',
      'JUBILACION',
      'FALLECIMIENTO'
    );
  END IF;
END $$;

-- ----------------------------------------------------------
-- 2. Tabla termination
-- ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS termination (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  persona_id     uuid NOT NULL REFERENCES persona(id),
  contrato_id    uuid NOT NULL REFERENCES contrato(id),
  motivo         motivo_termination NOT NULL,
  fecha_termination  date NOT NULL,
  descripcion    varchar(250),
  registrado_por uuid REFERENCES user(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Un contrato se cierra una sola vez: el histórico queda enlazado.
  CONSTRAINT uq_termination_contrato UNIQUE (contrato_id)
);

CREATE INDEX IF NOT EXISTS idx_termination_persona
  ON termination (persona_id, fecha_termination DESC);

COMMENT ON TABLE termination IS
  'Cierre laboral de un contrato. La persona queda INACTIVA y el user desactivado en la misma transacción.';

-- ----------------------------------------------------------
-- 3. Clase Employee y sus métodos
-- ----------------------------------------------------------
INSERT INTO clase (subsistema_id, nombre, descripcion)
SELECT s.id, 'Employee', 'Registro de personas y terminations'
FROM subsistema s
WHERE s.nombre = 'Payroll'
ON CONFLICT (subsistema_id, nombre) DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion)
SELECT c.id, m.nombre, m.descripcion
FROM clase c
CROSS JOIN (VALUES
  ('listar',        'Lista las personas con su contrato y su último termination'),
  ('ver',           'Devuelve una persona con sus contratos y terminations'),
  ('despedir',      'Cierra el contrato, inactiva la persona y desactiva su user'),
  ('listarDespidos','Lista el histórico de terminations'),
  ('listarMotivos', 'Devuelve los motivos de termination del enum')
) AS m(nombre, descripcion)
WHERE c.nombre = 'Employee'
  AND c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Payroll')
ON CONFLICT (clase_id, nombre) DO NOTHING;

-- ----------------------------------------------------------
-- 4. Permisos de método (solo RRHH y Superuser)
-- ----------------------------------------------------------
INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
FROM perfil pf
JOIN clase c
  ON c.nombre = 'Employee'
 AND c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Payroll')
JOIN metodo m
  ON m.clase_id = c.id
 AND m.nombre IN ('listar', 'ver', 'despedir', 'listarDespidos', 'listarMotivos')
WHERE pf.nombre_perfil IN ('RRHH', 'Superuser')
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------
-- 5. Opciones de menú
-- ----------------------------------------------------------
INSERT INTO opcion (subsistema_id, nombre, descripcion, orden)
SELECT s.id, o.nombre, o.descripcion, o.orden
FROM subsistema s
CROSS JOIN (VALUES
  ('Personas', 'Registro de personas y contratos', 11),
  ('Despidos', 'Histórico de terminations',            12)
) AS o(nombre, descripcion, orden)
WHERE s.nombre = 'Payroll'
ON CONFLICT (subsistema_id, nombre) DO NOTHING;

INSERT INTO permiso_opcion (perfil_id, opcion_id)
SELECT pf.id, o.id
FROM perfil pf
JOIN opcion o
  ON o.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Payroll')
 AND o.nombre IN ('Personas', 'Despidos')
WHERE pf.nombre_perfil IN ('RRHH', 'Superuser')
ON CONFLICT DO NOTHING;

COMMIT;
