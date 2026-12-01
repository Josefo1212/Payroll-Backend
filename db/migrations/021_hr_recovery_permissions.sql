-- ==========================================================
-- Migración 021 — Corrige los permissions de Session/Recovery
--
-- La migración 020 sembró los tres métodos para los nombres
-- 'Publico', 'Empleado', 'GerenteRRHH', 'Administrador' y
-- 'Superuser'. En la base viva los profiles son
-- 'Superuser', 'Administrador', 'RRHH' y 'Empleado': no
-- existen 'Publico' (el acceso anónimo lo da la lista blanca
-- de Security.executeMethod) ni 'GerenteRRHH' (se llama
-- 'RRHH'). Por eso RRHH se quedó sin los tres permissions.
--
-- Esta migración agrega los permissions que faltan. No se edita
-- la 020 porque ya está aplicada. Sin cambio de esquema.
--
-- Aplica sobre una base con 001–020. Idempotente.
-- ==========================================================

BEGIN;

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
FROM perfil pf
JOIN clase c
  ON c.nombre = 'Recovery'
 AND c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Session')
JOIN metodo m
  ON m.clase_id = c.id
WHERE pf.nombre_perfil = 'RRHH'
ON CONFLICT DO NOTHING;

COMMIT;
