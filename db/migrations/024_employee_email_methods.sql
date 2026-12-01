-- ==========================================================
-- Migración 024 — nombres de método del BO alineados con el contrato
-- del centro de emails y con la ficha del empleado.
--
-- `Security.executeMethod` busca el método por reflexión con
-- hasOwnProperty sobre el prototipo de la clase: el nombre sembrado en
-- `metodo` y el nombre del método JS deben ser idénticos. Idempotente.
-- ==========================================================

BEGIN;

INSERT INTO metodo (clase_id, nombre, descripcion, activo)
SELECT c.id, m.nombre, m.descripcion, true
  FROM clase c
  CROSS JOIN (
    VALUES
      ('resumenPeriodo', 'Resumen de emails de un período'),
      ('estadoPorReferencia', 'Estado de emails por recibo o termination'),
      ('vistaPreviaPagoPeriodo', 'Vista previa de recibos por email antes de pagar'),
      ('vistaPreviaDespido', 'Vista previa del email de termination'),
      ('encolarRecibosPeriodo', 'Encola recibos pendientes de un período pagado'),
      ('enviarPendientes', 'Fuerza una pasada de envío de la outbox'),
      ('reintentar', 'Reencola emails fallidos y los envía'),
      ('enviarPrueba', 'Envía un email de prueba (solo Superuser)'),
      ('ver', 'Detalle de un email')
  ) AS m(nombre, descripcion)
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE s.nombre = 'Payroll' AND c.nombre = 'Email'
ON CONFLICT DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion, activo)
SELECT c.id, m.nombre, m.descripcion, true
  FROM clase c
  CROSS JOIN (
    VALUES
      ('actualizarEmail', 'Corrige el email de una persona'),
      ('enviarEmailDespido', 'Encola el email de un termination antiguo')
  ) AS m(nombre, descripcion)
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE s.nombre = 'Payroll' AND c.nombre = 'Employee'
ON CONFLICT DO NOTHING;

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT DISTINCT pf.id, m.id
  FROM perfil pf
  CROSS JOIN metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE pf.nombre_perfil IN ('Superuser', 'Administrador', 'RRHH')
   AND s.nombre = 'Payroll'
   AND c.nombre IN ('Email', 'Employee')
   AND m.nombre IN (
     'resumenPeriodo', 'estadoPorReferencia', 'vistaPreviaPagoPeriodo',
     'vistaPreviaDespido', 'encolarRecibosPeriodo', 'enviarPendientes',
     'reintentar', 'ver', 'actualizarEmail', 'enviarEmailDespido'
   )
ON CONFLICT DO NOTHING;

-- El botón de prueba solo aparece para Superuser; la guarda del BO
-- repite la comprobación por si el perfil cambiara durante la sesión.
INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
  FROM perfil pf
  CROSS JOIN metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE pf.nombre_perfil = 'Superuser'
   AND s.nombre = 'Payroll' AND c.nombre = 'Email'
   AND m.nombre = 'enviarPrueba'
ON CONFLICT DO NOTHING;

COMMIT;
