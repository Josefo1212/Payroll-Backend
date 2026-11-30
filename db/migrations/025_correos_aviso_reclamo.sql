-- ==========================================================
-- Migración 025 — AVISO en la cola de correos e índice de reclamo
--
-- El front filtra la cola por AVISO (avisos colectivos) y por RECUPERACION,
-- que el BO traduce al valor real del enum RECUPERACION_CLAVE. El enum de la
-- BD solo tenía RECIBO_PAGO y DESPIDO: sin AVISO el filtro del front era
-- inválido y no había forma de clasificar los avisos colectivos.
--
-- ALTER TYPE queda fuera de BEGIN: el valor nuevo no se puede usar en la
-- misma transacción que lo crea. Idempotente. Aplica sobre una base 001–024.
-- ==========================================================

ALTER TYPE tipo_notificacion ADD VALUE IF NOT EXISTS 'AVISO';

BEGIN;

-- El worker reclama los pendientes ordenando por proximo_intento; sin este
-- índice parcial escanea toda la cola en cada pasada.
CREATE INDEX IF NOT EXISTS idx_notificacion_correo_proximo
  ON notificacion_correo (proximo_intento)
  WHERE estado = 'PENDIENTE';

COMMIT;
