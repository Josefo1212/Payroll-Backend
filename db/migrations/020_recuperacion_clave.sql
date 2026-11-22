-- ==========================================================
-- Migración 020 — Recuperación de contraseña (backend)
--
-- Agrega la clase Session/Recovery con tres métodos públicos:
--
--   solicitar    encola un correo con un enlace de un solo uso
--   verificar    dice si el enlace sigue siendo válido
--   restablecer  cambia la clave y revoca todas las sesiones
--
-- Tablas nuevas:
--   recuperacion_clave    token hasheado, vencimiento y consumo
--   intento_recuperacion  control de frecuencia por correo y por IP
--   notificacion_correo   cola (outbox) que afterwards envía el script
--
-- El token NUNCA se guarda en texto plano: solo su SHA-256 hex de 64
-- caracteres. El destino del correo sale de persona.email en la BD.
--
-- Aplica sobre una base con 001–019. Idempotente. db/schema.dbml se
-- actualiza en el mismo cambio (v13, 36 tablas).
-- ==========================================================

BEGIN;

-- ----------------------------------------------------------
-- 1. Enums (CREATE TYPE no admite IF NOT EXISTS)
-- ----------------------------------------------------------
DO $$
BEGIN
  CREATE TYPE estado_notificacion AS ENUM (
    'PENDIENTE', 'ENVIANDO', 'ENVIADO', 'FALLIDO'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  CREATE TYPE tipo_notificacion AS ENUM ('RECUPERACION_CLAVE');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- ----------------------------------------------------------
-- 2. Tablas
-- ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS recuperacion_clave (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  token_hash  varchar(64) NOT NULL UNIQUE,   -- SHA-256 hex, nunca el token plano
  expira_en   timestamptz NOT NULL,
  usado_en    timestamptz,                   -- null = vigente
  ip          varchar(45),
  creado_en   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recuperacion_usuario
  ON recuperacion_clave (usuario_id, creado_en DESC);

CREATE TABLE IF NOT EXISTS intento_recuperacion (
  id         bigserial PRIMARY KEY,
  correo     varchar(120) NOT NULL,
  ip         varchar(45),
  creado_en  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_intento_recuperacion_correo
  ON intento_recuperacion (correo, creado_en);
CREATE INDEX IF NOT EXISTS idx_intento_recuperacion_ip
  ON intento_recuperacion (ip, creado_en);

CREATE TABLE IF NOT EXISTS notificacion_correo (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo           tipo_notificacion NOT NULL,
  destinatario   varchar(120) NOT NULL,
  asunto         varchar(200) NOT NULL,
  cuerpo         text NOT NULL,
  estado         estado_notificacion NOT NULL DEFAULT 'PENDIENTE',
  proveedor      varchar(30),
  intentos       smallint NOT NULL DEFAULT 0,
  ultimo_error   text,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  enviado_en     timestamptz
);
CREATE INDEX IF NOT EXISTS idx_notificacion_correo_estado
  ON notificacion_correo (estado, creado_en);

-- ----------------------------------------------------------
-- 3. Clase y métodos (la reflexión exige nombres idénticos en código)
-- ----------------------------------------------------------
INSERT INTO clase (subsistema_id, nombre, descripcion)
SELECT s.id, 'Recovery', 'Recuperación de contraseña sin sesión'
FROM subsistema s
WHERE s.nombre = 'Session'
ON CONFLICT (subsistema_id, nombre) DO NOTHING;

INSERT INTO metodo (clase_id, nombre, descripcion)
SELECT c.id, m.nombre, m.descripcion
FROM clase c
CROSS JOIN (VALUES
  ('solicitar', 'Encola el correo con el enlace de restablecimiento'),
  ('verificar', 'Comprueba si un enlace de restablecimiento sigue vigente'),
  ('restablecer', 'Cambia la clave con un enlace de un solo uso')
) AS m(nombre, descripcion)
WHERE c.nombre = 'Recovery'
  AND c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Session')
ON CONFLICT (clase_id, nombre) DO NOTHING;

-- ----------------------------------------------------------
-- 4. Permisos de método
-- ----------------------------------------------------------
-- Publico sostiene el acceso anónimo; los otros perfiles cubren al usuario
-- que pide la recuperación estando autenticado.
INSERT INTO permiso_metodo (perfil_id, metodo_id)
SELECT pf.id, m.id
FROM perfil pf
JOIN clase c
  ON c.nombre = 'Recovery'
 AND c.subsistema_id = (SELECT id FROM subsistema WHERE nombre = 'Session')
JOIN metodo m
  ON m.clase_id = c.id
WHERE pf.nombre_perfil IN (
  'Publico', 'Empleado', 'GerenteRRHH', 'Administrador', 'Superusuario'
)
ON CONFLICT DO NOTHING;

COMMIT;
