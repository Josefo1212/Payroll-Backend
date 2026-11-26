-- ==========================================================
-- Migración 022 — correos de recibo pagado y de despido
--
-- ALTER TYPE queda fuera de BEGIN: el valor nuevo no se puede usar en la
-- misma transacción que lo crea. El resto del cambio es transaccional.
-- Aplica sobre una base con 001–021. Idempotente.
-- ==========================================================

ALTER TYPE tipo_notificacion ADD VALUE IF NOT EXISTS 'RECIBO_PAGO';
ALTER TYPE tipo_notificacion ADD VALUE IF NOT EXISTS 'DESPIDO';

BEGIN;

ALTER TABLE notificacion_correo
  ADD COLUMN IF NOT EXISTS referencia_id uuid,
  ADD COLUMN IF NOT EXISTS adjunto_nombre varchar(120),
  ADD COLUMN IF NOT EXISTS adjunto bytea;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notificacion_correo_referencia
  ON notificacion_correo (tipo, referencia_id, destinatario)
  WHERE referencia_id IS NOT NULL;

COMMIT;
