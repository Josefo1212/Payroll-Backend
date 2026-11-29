import "dotenv/config";
import { ErrorNegocio } from "../errors/ErrorNegocio.js";
import {
  PROVEEDORES,
  REINTENTOS_MAX,
  INTERVALO_BUCLE_MS,
} from "./CorreoEnvioService.js";
import { cuerpoHtml, esCorreoValido, normalizarCorreo } from "./NotificacionService.js";

const TIMEOUT_ENVIO_MS = 15_000;
const PROVEEDORES_LOCALES = new Set(["consola", "ethereal"]);
const OPCIONES_NUMERICAS = {
  CORREO_INTERVALO_MS: 10_000,
  CORREO_LOTE: 10,
  CORREO_MAX_INTENTOS: REINTENTOS_MAX,
};

// `ultimo_error` se guarda en la BD y se muestra en el centro de correos: no
// puede arrastrar credenciales de la URL ni claves de la cadena de conexión.
export const sanearError = (error) => {
  const texto = String(error?.message ?? error ?? "Error desconocido")
    .replace(/(https?:\/\/)[^\s"']+/gi, "$1[URL]")
    .replace(
      /\b(password|pass|clave|secret|token|api[_-]?key|apikey)\b\s*[:=]\s*\S+/gi,
      "$1=[REDACTADO]",
    )
    .replace(/[A-Za-z0-9+/_-]{40,}/g, "[REDACTADO]")
    .replace(/\s+/g, " ")
    .trim();
  return texto.slice(0, 300);
};

const numeroPositivo = (valor, defecto) => {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0 ? numero : defecto;
};

export const leerConfiguracionCorreo = (entorno = process.env) => {
  const proveedor = (entorno.CORREO_PROVEEDOR || "desactivado").toLowerCase();
  const config = {
    proveedor,
    remitente: String(entorno.CORREO_REMITENTE || "").trim(),
    nombreRemitente: String(entorno.CORREO_NOMBRE_REMITENTE || "Onyx Nómina").trim(),
    intervaloMs: numeroPositivo(
      entorno.CORREO_INTERVALO_MS,
      OPCIONES_NUMERICAS.CORREO_INTERVALO_MS,
    ),
    lote: Math.min(
      numeroPositivo(entorno.CORREO_LOTE, OPCIONES_NUMERICAS.CORREO_LOTE),
      100,
    ),
    maxIntentos: numeroPositivo(
      entorno.CORREO_MAX_INTENTOS,
      OPCIONES_NUMERICAS.CORREO_MAX_INTENTOS,
    ),
    adjuntarPdf: String(entorno.CORREO_ADJUNTAR_PDF ?? "true").toLowerCase() !== "false",
    apiUrl: String(entorno.CORREO_API_URL || "").trim(),
    apiKey: String(entorno.CORREO_API_KEY || "").trim(),
    smtp: configuracionSmtpSegura(entorno),
  };

  config.motivo = motivoSinConfigurar(config);
  config.configurado = config.motivo === null;
  return config;
};

const configuracionSmtpSegura = (entorno) => ({
  host: String(entorno.SMTP_HOST || "").trim(),
  puerto: Number(entorno.SMTP_PORT || 587),
  secure:
    entorno.SMTP_SECURE === "true" ||
    (!entorno.SMTP_SECURE && Number(entorno.SMTP_PORT || 587) === 465),
  usuario: String(entorno.SMTP_USER || "").trim(),
  clave: String(entorno.SMTP_PASS || "").trim(),
});

const motivoSinConfigurar = (config) => {
  if (!PROVEEDORES.has(config.proveedor)) {
    return `CORREO_PROVEEDOR=${config.proveedor} no es válido.`;
  }
  if (config.proveedor === "desactivado") {
    return "El envío está desactivado (CORREO_PROVEEDOR=desactivado).";
  }
  if (!config.remitente) {
    return "Falta CORREO_REMITENTE.";
  }
  if (config.proveedor === "smtp") {
    if (!config.smtp.host) {
      return "Falta SMTP_HOST.";
    }
    if (
      !Number.isInteger(config.smtp.puerto) ||
      config.smtp.puerto < 1 ||
      config.smtp.puerto > 65535
    ) {
      return "SMTP_PORT no es un puerto válido.";
    }
  }
  if (config.proveedor === "http") {
    if (!config.apiUrl) {
      return "Falta CORREO_API_URL.";
    }
    if (!config.apiKey) {
      return "Falta CORREO_API_KEY.";
    }
  }
  return null;
};

const conTimeout = async (promesa) => {
  let temporizador;
  try {
    return await Promise.race([
      promesa,
      new Promise((_, rechazar) => {
        temporizador = setTimeout(
          () => rechazar(new Error(`Tiempo de espera agotado (${TIMEOUT_ENVIO_MS / 1000} s).`)),
          TIMEOUT_ENVIO_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(temporizador);
  }
};

const adjuntosDe = (mensaje) =>
  (Array.isArray(mensaje.adjuntos) ? mensaje.adjuntos : [])
    .filter((adjunto) => adjunto?.content != null)
    .map((adjunto) => ({
      filename: String(adjunto.filename || "adjunto.pdf").slice(0, 120),
      content: Buffer.isBuffer(adjunto.content)
        ? adjunto.content
        : Buffer.from(adjunto.content),
    }));

const construirMensaje = (mensaje, config, codificar) => ({
  from: config.nombreRemitente
    ? { name: config.nombreRemitente, address: config.remitente }
    : config.remitente,
  to: mensaje.destinatario,
  subject: mensaje.asunto,
  text: mensaje.texto,
  html: mensaje.html || cuerpoHtml(mensaje.texto, mensaje.asunto),
  attachments: adjuntosDe(mensaje).map((adjunto) => ({
    filename: adjunto.filename,
    content: codificar
      ? adjunto.content.toString("base64")
      : adjunto.content,
    ...(codificar ? { encoding: "base64" } : {}),
  })),
});

class CorreoService {
  #config;
  #entorno;
  #transportePrueba = null;
  #workerActivo = false;

  constructor({ entorno = process.env } = {}) {
    this.#entorno = entorno;
    this.#config = leerConfiguracionCorreo(entorno);

    // `consola` y `ethereal` imprimen o usan una cuenta desechable: en
    // producción entregarían correo a nadie y dejarían una falsa sensación de
    // envío. Fallar aquí evita que el servidor arranque en ese estado.
    if (
      entorno.NODE_ENV === "production" &&
      PROVEEDORES_LOCALES.has(this.#config.proveedor)
    ) {
      throw new Error(
        `CORREO_PROVEEDOR=${this.#config.proveedor} está prohibido en producción.`,
      );
    }
  }

  get config() {
    return this.#config;
  }

  estado = () => {
    const { proveedor, configurado, motivo, remitente } = this.#config;
    return {
      proveedor,
      configurado,
      ...(motivo ? { motivo } : {}),
      remitente,
      workerActivo: this.#workerActivo,
    };
  };

  marcarWorker = (activo) => {
    this.#workerActivo = Boolean(activo);
  };

  enviar = async (mensaje) => {
    const destinatario = normalizarCorreo(mensaje?.destinatario);
    if (!esCorreoValido(destinatario)) {
      throw new ErrorNegocio("El destinatario del correo no es válido.", 400);
    }
    const asunto = String(mensaje.asunto ?? "")
      .trim()
      .slice(0, 200);
    if (!asunto) {
      throw new ErrorNegocio("El asunto del correo es obligatorio.", 400);
    }
    const texto = String(mensaje.texto ?? "");
    const preparado = {
      ...mensaje,
      destinatario,
      asunto,
      texto,
      html: mensaje.html || cuerpoHtml(texto, asunto),
    };
    const proveedor = this.#config.proveedor;

    if (!this.#config.configurado) {
      throw new Error(
        `Correo no configurado: ${this.#config.motivo}. El mensaje queda en la cola.`,
      );
    }

    if (proveedor === "consola") {
      console.info("[correo:consola]", {
        para: destinatario,
        asunto,
        caracteres: texto.length,
        adjuntos: adjuntosDe(preparado).map((adjunto) => adjunto.filename),
      });
      return { proveedor, mensajeId: `consola-${Date.now()}` };
    }

    if (proveedor === "smtp" || proveedor === "ethereal") {
      const transporte = await this.#transporteSmtp();
      try {
        const informacion = await conTimeout(
          transporte.sendMail(construirMensaje(preparado, this.#config, false)),
        );
        if (proveedor === "ethereal") {
          const modulo = await import("nodemailer");
          const nodemailer = modulo.default ?? modulo;
          console.info(
            `[correo:ethereal] Vista previa: ${nodemailer.getTestMessageUrl(informacion)}`,
          );
        }
        return { proveedor, mensajeId: informacion?.messageId ?? null };
      } finally {
        // Ethereal reutiliza la cuenta de prueba; cerrarla dejaría el
        // transporte inservible para los siguientes correos del lote.
        if (proveedor === "smtp") {
          transporte.close?.();
        }
      }
    }

    const respuesta = await conTimeout(
      fetch(this.#config.apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#config.apiKey}`,
        },
        body: JSON.stringify(construirMensaje(preparado, this.#config, true)),
        signal: AbortSignal.timeout(TIMEOUT_ENVIO_MS),
      }),
    );
    if (!respuesta.ok) {
      throw new Error(`El proveedor respondió HTTP ${respuesta.status}.`);
    }
    return { proveedor, mensajeId: respuesta.headers.get("x-message-id") };
  };

  #transporteSmtp = async () => {
    const modulo = await import("nodemailer");
    const nodemailer = modulo.default ?? modulo;

    if (this.#config.proveedor === "ethereal") {
      if (!this.#transportePrueba) {
        const cuenta = await conTimeout(nodemailer.createTestAccount());
        this.#transportePrueba = nodemailer.createTransport({
          host: "smtp.ethereal.email",
          port: 587,
          secure: false,
          auth: { user: cuenta.user, pass: cuenta.pass },
          connectionTimeout: TIMEOUT_ENVIO_MS,
          greetingTimeout: TIMEOUT_ENVIO_MS,
          socketTimeout: TIMEOUT_ENVIO_MS,
        });
      }
      return this.#transportePrueba;
    }

    const { host, puerto, secure, usuario, clave } = this.#config.smtp;
    return nodemailer.createTransport({
      host,
      port: puerto,
      secure,
      ...(usuario && clave ? { auth: { user: usuario, pass: clave } } : {}),
      connectionTimeout: TIMEOUT_ENVIO_MS,
      greetingTimeout: TIMEOUT_ENVIO_MS,
      socketTimeout: TIMEOUT_ENVIO_MS,
    });
  };
}

export const correoService = new CorreoService();
export { CorreoService, TIMEOUT_ENVIO_MS, INTERVALO_BUCLE_MS };
