import { randomBytes } from "node:crypto";
import { queries } from "./loader.js";
import { ErrorNegocio } from "../../errors/ErrorNegocio.js";
import { passwordService } from "../../services/PasswordService.js";
import { tokenService } from "../../services/TokenService.js";
import { origenesPermitidos } from "../../config/http.js";
import {
  RECUPERACION_MAX_SOLICITUDES,
  RECUPERACION_TTL_MINUTOS,
  RECUPERACION_URL,
  RECUPERACION_VENTANA_MINUTOS,
} from "../../config/security.js";

const COOKIE_ACCESS = "access_token";
const COOKIE_REFRESH = "refresh_token";
const CORREO_MAX = 120;
const TOKEN_BYTES = 32;
const TOKEN_PATRON = /^[A-Za-z0-9_-]{43}$/;
const MENSAJE_ENVIADO =
  "Si la cuenta existe, enviamos un correo con las instrucciones.";
const MENSAJE_INVALIDO = "El enlace no es válido o ya venció.";

const normalizarCorreo = (correo) => {
  if (typeof correo !== "string") {
    throw new ErrorNegocio("El correo es obligatorio.", 400);
  }

  const valor = correo.trim().toLowerCase();
  if (
    valor.length === 0 ||
    valor.length > CORREO_MAX ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor)
  ) {
    throw new ErrorNegocio("El correo no tiene un formato válido.", 400);
  }

  return valor;
};

const validarToken = (token) => {
  if (typeof token !== "string" || !TOKEN_PATRON.test(token)) {
    throw new ErrorNegocio(MENSAJE_INVALIDO, 400);
  }
  return token;
};

const urlDeRecuperacion = (token) => {
  const base = origenesPermitidos()[0] ?? "http://localhost:5173";
  const ruta = RECUPERACION_URL.startsWith("http")
    ? RECUPERACION_URL
    : `${base}${RECUPERACION_URL.startsWith("/") ? "" : "/"}${RECUPERACION_URL}`;
  const separador = ruta.includes("?") ? "&" : "?";
  return `${ruta}${separador}token=${encodeURIComponent(token)}`;
};

// Pausa corta y fija: ni cuenta inexistente ni cuenta válida responden al
// instante, para no filtrar la existencia del usuario por el tiempo.
const pausaRespuesta = () =>
  new Promise((resolve) => setTimeout(resolve, 120));

export class Recovery {
  #db;
  #req;

  constructor(db, req) {
    this.#db = db;
    this.#req = req;
  }

  async solicitar(correo) {
    const destino = normalizarCorreo(correo);
    const ip = this.#req?.ip ?? null;

    await this.#db.transaction(async (tx) => {
      const { rows: intentos } = await tx.query(
        queries.contarIntentosRecuperacion,
        [destino, ip, RECUPERACION_VENTANA_MINUTOS],
      );

      if (
        Number(intentos[0]?.total ?? 0) >= RECUPERACION_MAX_SOLICITUDES
      ) {
        throw new ErrorNegocio(
          "Demasiadas solicitudes. Intenta de nuevo más tarde.",
          429,
        );
      }

      await tx.query(queries.insertarIntentoRecuperacion, [destino, ip]);

      const { rows } = await tx.query(queries.buscarUsuarioPorCorreo, [destino]);
      const usuario = rows[0];

      // La misma respuesta para cuenta inexistente, inactiva o sin correo.
      // Solo se registró el intento, que es lo que limita el abuso.
      if (!usuario?.activo || !usuario.email) {
        return;
      }

      await tx.query(queries.invalidarRecuperacionesDeUsuario, [usuario.id]);

      const token = randomBytes(TOKEN_BYTES).toString("base64url");
      await tx.query(queries.insertarRecuperacion, [
        usuario.id,
        tokenService.hashToken(token),
        RECUPERACION_TTL_MINUTOS,
        ip,
      ]);

      await tx.query(queries.insertarNotificacion, [
        "RECUPERACION_CLAVE",
        usuario.email,
        "Restablece tu contraseña",
        `Abre ${urlDeRecuperacion(token)} para restablecer tu contraseña. ` +
          `El enlace vence en ${RECUPERACION_TTL_MINUTOS} minutos y solo se ` +
          `puede usar una vez. Si no solicitaste este cambio, ignora este correo.`,
      ]);
    });

    await pausaRespuesta();
    console.log("Recuperación de contraseña: solicitud procesada.");
    return { ok: true, mensaje: MENSAJE_ENVIADO };
  }

  async verificar(token) {
    const valor = validarToken(token);
    const { rows } = await this.#db.query(queries.buscarRecuperacionPorHash, [
      tokenService.hashToken(valor),
    ]);

    const fila = rows[0];
    const valida = Boolean(
      fila?.activo &&
        !fila.usado_en &&
        new Date(fila.expira_en).getTime() > Date.now(),
    );

    return { valida };
  }

  async restablecer(token, nuevaClave) {
    const valor = validarToken(token);
    passwordService.validar(nuevaClave);
    const hash = await passwordService.hashear(nuevaClave);

    await this.#db.transaction(async (tx) => {
      const { rows } = await tx.query(queries.buscarRecuperacionParaConsumir, [
        tokenService.hashToken(valor),
      ]);
      const fila = rows[0];

      if (
        !fila?.activo ||
        fila.usado_en ||
        new Date(fila.expira_en).getTime() <= Date.now()
      ) {
        throw new ErrorNegocio(MENSAJE_INVALIDO, 400);
      }

      await tx.query(queries.actualizarClavePorRecuperacion, [
        fila.usuario_id,
        hash,
      ]);
      await tx.query(queries.invalidarRecuperacionesDeUsuario, [fila.usuario_id]);
      await tx.query(queries.revokeAllUserTokens, [fila.usuario_id]);
      await tx.query(queries.borrarSesionesDeUsuario, [fila.usuario_id]);
      await tx.query(queries.insertarNotificacion, [
        "RECUPERACION_CLAVE",
        fila.email,
        "Tu contraseña fue actualizada",
        "Tu contraseña fue cambiada mediante el enlace de recuperación. " +
          "Si no fuiste tú, contacta al administrador.",
      ]);
    });

    const res = this.#req?.res;
    if (res?.clearCookie) {
      res.clearCookie(COOKIE_ACCESS, tokenService.opcionesBorradoCookie());
      res.clearCookie(COOKIE_REFRESH, tokenService.opcionesBorradoCookie());
    }

    console.log("Recuperación de contraseña: clave restablecida.");
    return { ok: true };
  }
}
