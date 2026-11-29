-- ==========================================================
-- Migración 024 — nombres de método del BO alineados con el contrato
-- del centro de correos y con la ficha del empleado.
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
      ('resumenPeriodo', 'Resumen de correos de un período'),
      ('estadoPorReferencia', 'Estado de correos por recibo o despido'),
      ('vistaPreviaPagoPeriodo', 'Vista previa de recibos por correo antes de pagar'),
      ('vistaPreviaDespido', 'Vista previa del correo de despido'),
      ('encolarRecibosPeriodo', 'Encola recibos pendientes de un período pagado'),
      ('enviarPendientes', 'Fuerza una pasada de envío de la outbox'),
      ('reintentar', 'Reencola correos fallidos y los envía'),
      ('enviarPrueba', 'Envía un correo de prueba (solo Superusuario)'),
      ('ver', 'Detalle de un correo')
  ) AS m(nombre, descripcion)
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE s.nombre = 'Payroll' AND c.nombre = 'Correo'
ON CONFLICT DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion, activo)
SELECT c.id, m.nombre, m.descripcion, true
  FROM clase c
  CROSS JOIN (
    VALUES
      ('actualizarEmail', 'Corrige el correo de una persona'),
      ('enviarCorreoDespido', 'Encola el correo de un despido antiguo')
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
 WHERE pf.nombre_perfil IN ('Superusuario', 'Administrador', 'RRHH')
   AND s.nombre = 'Payroll'
   AND c.nombre IN ('Correo', 'Employee')
   AND m.nombre IN (
     'resumenPeriodo', 'estadoPorReferencia', 'vistaPreviaPagoPeriodo',
     'vistaPreviaDespido', 'encolarRecibosPeriodo', 'enviarPendientes',
     'reintentar', 'ver', 'actualizarEmail', 'enviarCorreoDespido'
   )
ON CONFLICT DO NOTHING;

-- El botón de prueba solo aparece para Superusuario; la guarda del BO
-- repite la comprobación por si el perfil cambiara durante la sesión.
INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
  FROM perfil pf
  CROSS JOIN metodo m
  JOIN clase c ON c.id = m.clase_id
  JOIN subsistema s ON s.id = c.subsistema_id
 WHERE pf.nombre_perfil = 'Superusuario'
   AND s.nombre = 'Payroll' AND c.nombre = 'Correo'
   AND m.nombre = 'enviarPrueba'
ON CONFLICT DO NOTHING;

COMMIT;
