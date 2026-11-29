import { cuerpoHtml } from "./NotificacionService.js";

// Los parámetros del worker se leen del entorno para que el arranque respete
// .env sin reedear el código. El proveedor `falso` (marcaba ENVIADO sin
// entregar) se eliminó: un correo marcado como enviado debe haberse entregado.
export const REINTENTOS_MAX = Number(process.env.CORREO_MAX_INTENTOS || 5);
export const INTERVALO_BUCLE_MS = Number(process.env.CORREO_INTERVALO_MS || 10_000);

export const PROVEEDORES = new Set([
  "smtp",
  "http",
  "consola",
  "desactivado",
  "ethereal",
]);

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
    proveedor: valor("--proveedor", "desactivado"),
    limite: Number(valor("--limite", "10")),
    bucle: tiene("--bucle"),
  };
};

export const validarOpciones = ({ limite, proveedor }) => {
  if (!Number.isInteger(limite) || limite < 1 || limite > 100) {
    throw new Error("--limite debe ser un entero entre 1 y 100.");
  }
  if (!PROVEEDORES.has(proveedor)) {
    throw new Error(
      `--proveedor debe ser uno de: ${[...PROVEEDORES].join(", ")}.`,
    );
  }
};

export const debeReintentar = (estado, intentos) =>
  estado === "FALLIDO" && Number(intentos) < REINTENTOS_MAX;

// Backoff exponencial: 30 s × 2^(intentos-1). El primer fallo espera 30 s.
export const retardo = (intentos) =>
  30_000 * 2 ** Math.max(0, Number(intentos) - 1);

export const configuracionSmtp = (entorno = process.env) => {
  const host = entorno.SMTP_HOST;
  const puerto = Number(entorno.SMTP_PORT || 587);
  const usuario = entorno.SMTP_USER;
  const clave = entorno.SMTP_PASS;
  const remitente = entorno.CORREO_REMITENTE;

  if (!host || !remitente || !Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    throw new Error(
      "SMTP_HOST, SMTP_PORT y CORREO_REMITENTE son obligatorios con el proveedor smtp.",
    );
  }

  return {
    transport: {
      host,
      port: puerto,
      secure: entorno.SMTP_SECURE === "true" || puerto === 465,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 15_000,
      ...(usuario && clave ? { auth: { user: usuario, pass: clave } } : {}),
    },
    remitente,
  };
};

const nombreAdjunto = (correo) => correo.adjunto_nombre || "adjunto.pdf";

export const mensajeHttp = (correo, remitente, nombreRemitente) => ({
  from: nombreRemitente
    ? { name: nombreRemitente, address: remitente }
    : remitente,
  to: correo.destinatario,
  subject: correo.asunto,
  text: correo.texto ?? correo.cuerpo,
  html: correo.html ?? cuerpoHtml(correo.texto ?? correo.cuerpo, correo.asunto),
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

export const mensajeSmtp = (correo, remitente, nombreRemitente) => ({
  from: nombreRemitente
    ? { name: nombreRemitente, address: remitente }
    : remitente,
  to: correo.destinatario,
  subject: correo.asunto,
  text: correo.texto ?? correo.cuerpo,
  html: correo.html ?? cuerpoHtml(correo.texto ?? correo.cuerpo, correo.asunto),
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
