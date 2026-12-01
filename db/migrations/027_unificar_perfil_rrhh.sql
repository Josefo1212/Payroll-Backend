-- Unifica el perfil legado GerenteRRHH en RRHH.
--
-- Motivo: el seed pasó a crear RRHH (nombre canónico que usan 002/003/004/005);
-- si una base vieja conserva un GerenteRRHH duplicado (por ejemplo, porque se
-- corrió el seed después de 001), sus permisos y usuarios se migran a RRHH y
-- la fila legada se elimina. Idempotente: si no hay GerenteRRHH, no hace nada.
BEGIN;

INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT r.id, pm.metodo_id
FROM perfil r
JOIN perfil g ON g.nombre_perfil = 'GerenteRRHH'
JOIN permiso_metodo pm ON pm.perfil_id = g.id
WHERE r.nombre_perfil = 'RRHH'
ON CONFLICT DO NOTHING;

INSERT INTO permiso_opcion (perfil_id, opcion_id)
SELECT r.id, po.opcion_id
FROM perfil r
JOIN perfil g ON g.nombre_perfil = 'GerenteRRHH'
JOIN permiso_opcion po ON po.perfil_id = g.id
WHERE r.nombre_perfil = 'RRHH'
ON CONFLICT DO NOTHING;

INSERT INTO usuario_perfil (usuario_id, perfil_id)
SELECT up.usuario_id, r.id
FROM perfil r
JOIN perfil g ON g.nombre_perfil = 'GerenteRRHH'
JOIN usuario_perfil up ON up.perfil_id = g.id
WHERE r.nombre_perfil = 'RRHH'
ON CONFLICT DO NOTHING;

DELETE FROM permiso_metodo
 WHERE perfil_id IN (SELECT id FROM perfil WHERE nombre_perfil = 'GerenteRRHH')
   AND EXISTS (SELECT 1 FROM perfil WHERE nombre_perfil = 'RRHH');

DELETE FROM permiso_opcion
 WHERE perfil_id IN (SELECT id FROM perfil WHERE nombre_perfil = 'GerenteRRHH')
   AND EXISTS (SELECT 1 FROM perfil WHERE nombre_perfil = 'RRHH');

DELETE FROM usuario_perfil
 WHERE perfil_id IN (SELECT id FROM perfil WHERE nombre_perfil = 'GerenteRRHH')
   AND EXISTS (SELECT 1 FROM perfil WHERE nombre_perfil = 'RRHH');

DELETE FROM perfil
 WHERE nombre_perfil = 'GerenteRRHH'
   AND EXISTS (SELECT 1 FROM perfil WHERE nombre_perfil = 'RRHH');

COMMIT;
