export const MAX_INTENTOS_FALLIDOS = Number(
  process.env.LOGIN_MAX_ATTEMPTS || 5,
);
export const MINUTOS_BLOQUEO = Number(process.env.LOGIN_BLOCK_MINUTES || 15);

export const CORREO_MAX = 120;
export const MENSAJE_CORREO_INVALIDO = "El email no tiene un formato válido.";

// Límite por IP de intentos fallidos de login (fuerza bruta distribuida).
// Es independiente del bloqueo por cuenta: aquel protege una cuenta, este
// protege el endpoint desde una misma IP.
export const MAX_FALLOS_LOGIN_POR_IP = Number(
  process.env.LOGIN_RATE_MAX || 10,
);
export const MINUTOS_VENTANA_LOGIN = Number(
  process.env.LOGIN_RATE_WINDOW_MINUTES || 15,
);

// Recuperación de contraseña: enlace de un solo uso y control de frecuencia.
export const RECUPERACION_TTL_MINUTOS = Number(
  process.env.RECUPERACION_TTL_MINUTOS || 30,
);
export const RECUPERACION_MAX_SOLICITUDES = Number(
  process.env.RECUPERACION_MAX_SOLICITUDES || 3,
);
export const RECUPERACION_VENTANA_MINUTOS = Number(
  process.env.RECUPERACION_VENTANA_MINUTOS || 60,
);
export const RECUPERACION_URL =
  process.env.RECUPERACION_URL || "/recuperar-clave";
