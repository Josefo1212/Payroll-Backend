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

// Los avisos colectivos llegan de una consulta con una fila por persona (y
// otra por perfil de gestor). Se deduplican por correo normalizado para que
// RRHH con varios perfiles reciba un solo mensaje.
export const destinatariosUnicos = (filas = [], excluirPersonaId = null) => {
  const vistos = new Set();
  return filas.reduce((destinatarios, fila) => {
    const personaId = fila.persona_id ?? fila.id ?? null;
    const destinatario = normalizarCorreo(fila.email ?? fila.destinatario);
    if (
      (excluirPersonaId && personaId === excluirPersonaId) ||
      !esCorreoValido(destinatario) ||
      vistos.has(destinatario)
    ) {
      return destinatarios;
    }
    vistos.add(destinatario);
    const nombre = [fila.primer_nombre, fila.primer_apellido]
      .filter(Boolean)
      .join(" ");
    destinatarios.push({
      personaId,
      destinatario,
      nombre,
      esGestor: Boolean(fila.es_gestor),
    });
    return destinatarios;
  }, []);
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

  // Encuela el mismo aviso a cada destinatario con una plantilla distinta
  // (el saludo lleva el nombre de quien recibe el correo). Un fallo puntual
  // no revierte la operación que originó el aviso: `encolar` ya usa savepoints.
  encolarColectivo = async (
    cliente,
    {
      destinatarios = [],
      tipo,
      referenciaTipo,
      referenciaId = null,
      periodoId = null,
      creadoPor = null,
      construirMensaje,
    },
  ) => {
    let encolados = 0;
    let omitidos = 0;
    for (const destinatario of destinatarios) {
      const mensaje = construirMensaje(destinatario);
      const encolado = await this.encolar(cliente, {
        tipo,
        destinatario: destinatario.destinatario,
        asunto: mensaje.asunto,
        cuerpo: mensaje.texto,
        referenciaTipo,
        referenciaId,
        periodoId,
        personaId: destinatario.personaId,
        creadoPor,
      });
      if (encolado) {
        encolados += 1;
      } else {
        omitidos += 1;
      }
    }
    return { encolados, omitidos };
  };
}

export const notificacionService = new NotificacionService();
