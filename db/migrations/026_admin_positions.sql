-- ==========================================================
-- Migración 026 — Administración de positions
--
-- Ya aplicada en el branch de desarrollo de Neon: crea los cuatro métodos
-- nuevos de Payroll/Cargo y sus permissions. Este archivo recupera el SQL que
-- faltaba en db/migrations/ para que un branch nuevo llegue al mismo estado.
--
-- Solo Superuser crea, edita, desactiva y fija la tarifa de un position.
-- Administrador también puede listar el catálogo completo (activos e
-- inactivos), igual que en la administración de profiles; RRHH conserva
-- listarCargosTarifa para los selector de nómina.
--
-- Idempotente. Aplica sobre una base 001–025.
-- ==========================================================

BEGIN;

INSERT INTO metodo (clase_id, nombre, descripcion)
SELECT c.id, m.nombre, m.descripcion
FROM clase c
JOIN subsistema s ON s.id = c.subsistema_id AND s.nombre = 'Payroll'
CROSS JOIN (VALUES
  ('listarCargosAdmin',  'Lista positions activos e inactivos para administración'),
  ('crearCargo',         'Crea un position'),
  ('editarCargo',        'Edita nombre, descripción y tarifa de un position'),
  ('cambiarEstadoCargo', 'Activa o desactiva un position')
) AS m(nombre, descripcion)
WHERE c.nombre = 'Cargo'
ON CONFLICT (clase_id, nombre) DO NOTHING;

-- La 004 concedía todos los métodos de Payroll a RRHH y Administrador. Al
-- nacer estos métodos en una base ya sembrada no heredaban permissions, pero en
-- una instalación nueva sí: revocarlos deja una sola verdad en ambos casos.
DELETE FROM permiso_metodo pm
WHERE pm.metodo_id IN (
  SELECT m.id
  FROM metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
  WHERE s.nombre = 'Payroll'
    AND c.nombre = 'Cargo'
    AND m.nombre IN (
      'actualizarValorHora', 'crearCargo', 'editarCargo', 'cambiarEstadoCargo'
    )
)
AND pm.perfil_id NOT IN (
  SELECT id FROM perfil WHERE nombre_perfil = 'Superuser'
);

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
FROM perfil pf
JOIN clase c ON c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Payroll')
JOIN metodo m ON m.clase_id = c.id
WHERE c.nombre = 'Cargo'
  AND pf.nombre_perfil = 'Superuser'
  AND m.nombre IN (
    'listarCargosAdmin', 'crearCargo', 'editarCargo', 'cambiarEstadoCargo'
  )
ON CONFLICT DO NOTHING;

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
FROM perfil pf
JOIN clase c ON c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Payroll')
JOIN metodo m ON m.clase_id = c.id
WHERE c.nombre = 'Cargo'
  AND pf.nombre_perfil = 'Administrador'
  AND m.nombre = 'listarCargosAdmin'
ON CONFLICT DO NOTHING;

COMMIT;
