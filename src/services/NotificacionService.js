import { queries } from "../bo/Session/loader.js";
import { CORREO_MAX, MENSAJE_CORREO_INVALIDO } from "../config/security.js";
import { ErrorNegocio } from "../errors/ErrorNegocio.js";

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SAVEPOINT = "notificacion_correo";

export const normalizarCorreo = (valor) =>
  typeof valor === "string" ? valor.trim().toLowerCase() : "";

export const esCorreoValido = (valor) => {
  const correo = normalizarCorreo(valor);
  return correo.length > 0 && correo.length <= CORREO_MAX && CORREO.test(correo);
};

export const validarCorreo = (valor, { opcional = false } = {}) => {
  const correo = normalizarCorreo(valor);
  if (!correo) {
    if (opcional) {
      return null;
    }
    throw new ErrorNegocio(MENSAJE_CORREO_INVALIDO, 400);
  }
  if (!esCorreoValido(correo)) {
    throw new ErrorNegocio(MENSAJE_CORREO_INVALIDO, 400);
  }
  return correo;
};

export const cuerpoHtml = (cuerpo, asunto = "") => {
  const escapar = (texto) =>
    String(texto ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const titulo = asunto ? `<h2>${escapar(asunto)}</h2>` : "";
  const parrafos = escapar(cuerpo)
    .split(/\n{2,}/)
    .map((parrafo) => `<p>${parrafo.replaceAll("\n", "<br>")}</p>`)
    .join("");
  return `<!doctype html><html lang="es"><body>${titulo}${parrafos}</body></html>`;
};

class NotificacionService {
  encolar = async (cliente, datos, preparar = null, opciones = {}) => {
    const destinatario = normalizarCorreo(datos.destinatario);
    if (!esCorreoValido(destinatario)) {
      return false;
    }

    let savepointCreado = false;
    try {
      const preparado = preparar ? await preparar() : null;
      await cliente.query(`SAVEPOINT ${SAVEPOINT}`);
      savepointCreado = true;
      const { rows } = await cliente.query(queries.insertarNotificacionReferencia, [
        datos.tipo,
        destinatario,
        datos.asunto,
        datos.cuerpo,
        datos.referenciaId ?? null,
        preparado?.adjuntoNombre ?? null,
        preparado?.adjunto ?? null,
        datos.referenciaTipo ?? null,
        datos.periodoId ?? null,
        datos.personaId ?? null,
        datos.creadoPor ?? null,
      ]);
      await cliente.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      // `devolverId` lo usan los BO que necesitan la referencia de la fila
      // (por ejemplo el resultado del despido). El resto sigue recibiendo
      // un booleano, que es lo que comprueban las pruebas existentes.
      if (opciones.devolverId) {
        return rows?.[0]?.id ?? true;
      }
      return Boolean(rows?.[0]?.id ?? rows?.length);
    } catch (error) {
      if (savepointCreado) {
        try {
          await cliente.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
          await cliente.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
        } catch (errorSavepoint) {
          console.error(
            "No se pudo liberar el savepoint de notificación:",
            errorSavepoint?.message ?? errorSavepoint,
          );
        }
      }
      console.error("No se pudo encolar el correo:", {
        tipo: datos.tipo,
        referenciaId: datos.referenciaId,
        motivo: error?.message ?? error,
      });
      return false;
    }
  };
}

export const notificacionService = new NotificacionService();
