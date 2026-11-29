import { randomUUID } from "node:crypto";
import { queries } from "./loader.js";
import { ErrorNegocio } from "../../errors/ErrorNegocio.js";
import { usuarioIdDeSesion } from "./_scope.js";
import { correoService } from "../../services/CorreoService.js";
import { correoWorker } from "../../services/CorreoWorker.js";
import { plantillaCorreoService } from "../../services/PlantillaCorreoService.js";
import {
  notificacionService,
  validarCorreo,
} from "../../services/NotificacionService.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS = new Set(["RECIBO_PAGO", "DESPIDO", "RECUPERACION", "AVISO"]);
const ESTADOS = new Set(["PENDIENTE", "ENVIANDO", "ENVIADO", "FALLIDO"]);

const exigirUuid = (valor, campo) => {
  if (typeof valor !== "string" || !UUID.test(valor)) {
    throw new ErrorNegocio(`${campo} debe ser un UUID válido.`, 400);
  }
  return valor;
};

const contar = (filas) =>
  filas.reduce(
    (totales, fila) => ({ ...totales, [fila.estado]: Number(fila.total) }),
    { PENDIENTE: 0, ENVIANDO: 0, ENVIADO: 0, FALLIDO: 0 },
  );

// Métodos del prototipo: Security.executeMethod los busca con hasOwnProperty
// sobre Correo.prototype. Los campos flecha de clase NO serían visibles.
class Correo {
  constructor(db, req) {
    this.db = db;
    this.req = req;
  }

  async listar({
    tipo = null,
    estado = null,
    periodoId = null,
    personaId = null,
    busqueda = "",
    limite = 20,
    offset = 0,
  } = {}) {
    if (tipo !== null && !TIPOS.has(tipo)) {
      throw new ErrorNegocio("tipo no es válido.", 400);
    }
    if (estado !== null && !ESTADOS.has(estado)) {
      throw new ErrorNegocio("estado no es válido.", 400);
    }
    if (periodoId !== null) {
      exigirUuid(periodoId, "periodoId");
    }
    if (personaId !== null) {
      exigirUuid(personaId, "personaId");
    }
    const limiteEntero = Number(limite);
    const offsetEntero = Number(offset);
    if (!Number.isInteger(limiteEntero) || limiteEntero < 1 || limiteEntero > 100) {
      throw new ErrorNegocio("limite debe ser un entero entre 1 y 100.", 400);
    }
    if (!Number.isInteger(offsetEntero) || offsetEntero < 0) {
      throw new ErrorNegocio("offset debe ser un entero mayor o igual a 0.", 400);
    }
    const texto = String(busqueda ?? "").trim().slice(0, 120) || null;
    const params = [tipo, estado, periodoId, personaId, texto, limiteEntero, offsetEntero];

    const [{ rows: correos }, { rows: conteo }] = await Promise.all([
      this.db.query(queries.listarCorreos, params),
      this.db.query(queries.contarCorreos, params.slice(0, 5)),
    ]);
    return {
      correos,
      total: Number(conteo[0]?.total ?? 0),
      limite: limiteEntero,
      offset: offsetEntero,
    };
  }

  async estado() {
    return correoService.estado();
  }

  async resumen({ periodoId = null } = {}) {
    if (periodoId !== null) {
      exigirUuid(periodoId, "periodoId");
    }
    const [{ rows: porEstado }, { rows: porPeriodo }] = await Promise.all([
      this.db.query(queries.resumenCorreos),
      this.db.query(queries.resumenCorreosPorPeriodo),
    ]);
    const totales = contar(porEstado);
    const periodos = porPeriodo.reduce((acc, fila) => {
      const actual = acc[fila.periodo_id] ?? {
        periodoId: fila.periodo_id,
        ...contar([]),
      };
      return {
        ...acc,
        [fila.periodo_id]: { ...actual, [fila.estado]: Number(fila.total) },
      };
    }, {});

    return {
      totales,
      porPeriodo: Object.values(periodos),
      ...(periodoId ? { periodo: periodos[periodoId] ?? contar([]) } : {}),
    };
  }

  async procesar({ periodoId = null, ids = null } = {}) {
    if (periodoId !== null) {
      exigirUuid(periodoId, "periodoId");
    }
    const validos = Array.isArray(ids) ? ids.map((id) => exigirUuid(id, "ids")) : null;
    if (validos && validos.length > 200) {
      throw new ErrorNegocio("ids no puede tener más de 200 elementos.", 400);
    }
    return correoWorker.procesarAhora({
      periodoId,
      ids: validos?.length ? validos : null,
    });
  }

  async reenviar(correoId) {
    exigirUuid(correoId, "correoId");
    const { rows } = await this.db.query(queries.findCorreoPorId, [correoId]);
    const correo = rows[0];
    if (!correo) {
      throw new ErrorNegocio("El correo no existe.", 404);
    }
    if (!["FALLIDO", "ENVIADO"].includes(correo.estado)) {
      throw new ErrorNegocio(
        "Solo se pueden reenviar correos ENVIADOS o FALLIDOS.",
        409,
      );
    }
    const { rows: actualizados } = await this.db.query(queries.reenviarCorreo, [correoId]);
    if (!actualizados[0]) {
      throw new ErrorNegocio("No se pudo reencolar el correo.", 409);
    }
    return actualizados[0];
  }

  async plantillas() {
    return plantillaCorreoService.listar();
  }

  async vistaPrevia(clave, datos = {}) {
    try {
      return plantillaCorreoService.vistaPrevia(clave, datos);
    } catch (error) {
      throw new ErrorNegocio(error.message, 400);
    }
  }

  async actualizarEmail(personaId, email) {
    exigirUuid(personaId, "personaId");
    const correo = validarCorreo(email);
    const { rows: personas } = await this.db.query(queries.findPersonaParaCorreo, [
      personaId,
    ]);
    if (!personas[0]) {
      throw new ErrorNegocio("La persona no existe.", 404);
    }
    try {
      const { rows } = await this.db.query(queries.actualizarEmailPersona, [
        personaId,
        correo,
      ]);
      return { persona: rows[0] };
    } catch (error) {
      if (error?.code === "23505") {
        throw new ErrorNegocio("Ese correo ya está registrado.", 409);
      }
      throw error;
    }
  }

  async enviarCorreoDespido(despidoId, nota = null) {
    exigirUuid(despidoId, "despidoId");
    const creadoPor = usuarioIdDeSesion(this.req);
    const { rows } = await this.db.query(queries.findDespidoParaCorreo, [despidoId]);
    const despido = rows[0];
    if (!despido) {
      throw new ErrorNegocio("El despido no existe.", 404);
    }
    const destinatario = validarCorreo(despido.email, { opcional: true });
    if (!destinatario) {
      throw new ErrorNegocio("La persona no tiene un correo válido.", 400);
    }

    const nombre = [despido.primer_nombre, despido.primer_apellido]
      .filter(Boolean)
      .join(" ");
    const mensaje = plantillaCorreoService.construir("DESPIDO", {
      nombre,
      motivo: despido.motivo,
      fecha: despido.fecha_despido,
      nota,
      contacto: process.env.EMPRESA_CONTACTO_RRHH || "Departamento de Recursos Humanos",
    });
    const referenciaId = randomUUID();

    return this.db.transaction(async (cliente) => {
      const encolado = await notificacionService.encolar(
        cliente,
        {
          tipo: "DESPIDO",
          destinatario,
          asunto: mensaje.asunto,
          cuerpo: mensaje.texto,
          referenciaTipo: "DESPIDO_REENVIO",
          referenciaId,
          personaId: despido.persona_id,
          creadoPor,
        },
        null,
      );
      if (!encolado) {
        throw new ErrorNegocio("No se pudo encolar el correo.", 409);
      }
      return { id: referenciaId, destinatario, asunto: mensaje.asunto };
    });
  }
}

export { Correo };
