import { cuerpoHtml } from "./NotificacionService.js";

export const REINTENTOS_MAX = 5;
export const INTERVALO_BUCLE_MS = 60_000;

export const leerOpciones = (argumentos = []) => {
  const tiene = (nombre) => argumentos.includes(nombre);
  const valor = (nombre, defecto) => {
    const indice = argumentos.indexOf(nombre);
    if (indice < 0) {
      return defecto;
    }
    const siguiente = argumentos[indice + 1];
    return siguiente && !siguiente.startsWith("--") ? siguiente : defecto;
  };

  return {
    simular: tiene("--simular"),
    proveedor: valor("--proveedor", "falso"),
    limite: Number(valor("--limite", "20")),
    bucle: tiene("--bucle"),
  };
};

export const validarOpciones = ({ limite, proveedor }) => {
  if (!Number.isInteger(limite) || limite < 1 || limite > 100) {
    throw new Error("--limite debe ser un entero entre 1 y 100.");
  }
  if (!["falso", "http", "smtp"].includes(proveedor)) {
    throw new Error("--proveedor debe ser falso, http o smtp.");
  }
};

export const debeReintentar = (estado, intentos) =>
  estado === "FALLIDO" && Number(intentos) < REINTENTOS_MAX;

export const retardo = (intentos) =>
  Math.min(500 * 2 ** Number(intentos), 30_000);

export const configuracionSmtp = (entorno = process.env) => {
  const host = entorno.SMTP_HOST;
  const puerto = Number(entorno.SMTP_PORT || 587);
  const usuario = entorno.SMTP_USER;
  const clave = entorno.SMTP_PASS;
  const remitente = entorno.CORREO_REMITENTE;

  if (!host || !remitente || !Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    throw new Error(
      "SMTP_HOST, SMTP_PORT y CORREO_REMITENTE son obligatorios con --proveedor smtp.",
    );
  }

  return {
    transport: {
      host,
      port: puerto,
      secure: puerto === 465,
      ...(usuario && clave ? { auth: { user: usuario, pass: clave } } : {}),
    },
    remitente,
  };
};

const nombreAdjunto = (correo) => correo.adjunto_nombre || "adjunto.pdf";

export const mensajeHttp = (correo, remitente) => ({
  from: remitente,
  to: correo.destinatario,
  subject: correo.asunto,
  text: correo.cuerpo,
  html: cuerpoHtml(correo.cuerpo, correo.asunto),
  ...(correo.adjunto
    ? {
        attachments: [
          {
            filename: nombreAdjunto(correo),
            content: Buffer.from(correo.adjunto).toString("base64"),
            encoding: "base64",
          },
        ],
      }
    : {}),
});

export const mensajeSmtp = (correo, remitente) => ({
  from: remitente,
  to: correo.destinatario,
  subject: correo.asunto,
  text: correo.cuerpo,
  html: cuerpoHtml(correo.cuerpo, correo.asunto),
  ...(correo.adjunto
    ? {
        attachments: [
          {
            filename: nombreAdjunto(correo),
            content: Buffer.from(correo.adjunto),
          },
        ],
      }
    : {}),
});
