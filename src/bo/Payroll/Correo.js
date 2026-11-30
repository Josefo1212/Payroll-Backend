import Decimal from "decimal.js";
import { queries } from "./loader.js";
import { ErrorNegocio } from "../../errors/ErrorNegocio.js";
import { esSuperusuario, usuarioIdDeSesion } from "./_scope.js";
import { aFechaISO, esFechaISOValida } from "./_fechas.js";
import { correoService, sanearError } from "../../services/CorreoService.js";
import { correoWorker } from "../../services/CorreoWorker.js";
import { plantillaCorreoService } from "../../services/PlantillaCorreoService.js";
import {
  cuerpoHtml,
  esCorreoValido,
  notificacionService,
  validarCorreo,
} from "../../services/NotificacionService.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS = new Set([
  "RECUPERACION_CLAVE",
  // El front expone RECUPERACION; el enum de la BD dice RECUPERACION_CLAVE.
  "RECUPERACION",
  "RECIBO_PAGO",
  "DESPIDO",
  "AVISO",
]);
const TIPOS_SALIDA = { RECUPERACION_CLAVE: "RECUPERACION" };
const ESTADOS = new Set(["PENDIENTE", "ENVIANDO", "ENVIADO", "FALLIDO"]);
const REFERENCIAS = new Set(["RECIBO", "RECIBO_PAGO", "DESPIDO"]);
const METODOS_PAGO_TEXTO = {
  TRANSFERENCIA: "Transferencia",
  PAGO_MOVIL: "Pago móvil",
  EFECTIVO: "Efectivo",
  CHEQUE: "Cheque",
};

const monto = (valor) => new Decimal(valor ?? 0).toFixed(2);
const nombreDe = (fila) =>
  [fila?.primer_nombre, fila?.primer_apellido].filter(Boolean).join(" ");
const sinCorreoDe = (recibo) => ({
  personaId: recibo.persona_id,
  nombre: nombreDe(recibo),
  cedula: recibo.cedula,
  reciboId: recibo.id,
});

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
    limite = 50,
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
    const tipoBD = tipo === "RECUPERACION" ? "RECUPERACION_CLAVE" : tipo;
    const params = [tipoBD, estado, periodoId, personaId, texto, limiteEntero, offsetEntero];

    const [{ rows: correos }, { rows: conteo }] = await Promise.all([
      this.db.query(queries.listarCorreos, params),
      this.db.query(queries.contarCorreos, params.slice(0, 5)),
    ]);
    return {
      correos: correos.map((fila) => ({
        ...fila,
        tipo: TIPOS_SALIDA[fila.tipo] ?? fila.tipo,
        intentos: Number(fila.intentos ?? 0),
      })),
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

    const proveedor = correoService.estado();
    return {
      // Campos del centro de correos (A4). `totales`/`porPeriodo` se mantienen
      // para las pantallas que ya consumían este método.
      ...proveedor,
      pendientes: totales.PENDIENTE,
      enviando: totales.ENVIANDO,
      enviados: totales.ENVIADO,
      fallidos: totales.FALLIDO,
      totales,
      porPeriodo: Object.values(periodos),
      ...(periodoId ? { periodo: periodos[periodoId] ?? contar([]) } : {}),
    };
  }

  async ver(id) {
    exigirUuid(id, "id");
    const { rows } = await this.db.query(queries.findCorreoPorIdDetalle, [id]);
    if (!rows[0]) {
      throw new ErrorNegocio("El correo no existe.", 404);
    }
    return rows[0];
  }

  // Resumen del pago de un período: cuántos recibos tienen correo y quiénes
  // no. No envía ni encola nada; es la vista previa del modal de pago.
  async vistaPreviaPagoPeriodo(periodoId) {
    exigirUuid(periodoId, "periodoId");
    const { rows } = await this.db.query(queries.findRecibosParaCorreoPorPeriodo, [
      periodoId,
    ]);
    const lista = rows.map((recibo) => ({
      reciboId: recibo.id,
      personaId: recibo.persona_id,
      nombre: nombreDe(recibo),
      cedula: recibo.cedula,
      email: esCorreoValido(recibo.email) ? recibo.email.toLowerCase() : null,
      conCorreo: esCorreoValido(recibo.email),
    }));
    return {
      total: lista.length,
      conCorreo: lista.filter((item) => item.conCorreo).length,
      sinCorreo: lista.filter((item) => !item.conCorreo).length,
      lista,
    };
  }

  async resumenPeriodo(periodoId) {
    exigirUuid(periodoId, "periodoId");
    const [{ rows: recibos }, { rows: conteos }] = await Promise.all([
      this.db.query(queries.findRecibosParaCorreoPorPeriodo, [periodoId]),
      this.db.query(queries.resumenCorreosPorPeriodo),
    ]);
    const porEstado = contar(
      conteos
        .filter((fila) => fila.periodo_id === periodoId)
        .map((fila) => ({ estado: fila.estado, total: fila.total })),
    );
    return {
      total: recibos.length,
      enviados: porEstado.ENVIADO,
      pendientes: porEstado.PENDIENTE + porEstado.ENVIANDO,
      fallidos: porEstado.FALLIDO,
      sinCorreo: recibos.filter((recibo) => !esCorreoValido(recibo.email)).map(sinCorreoDe),
    };
  }

  // Render de la plantilla sin tocar la outbox: el modal de despido muestra
  // exactamente el texto que se enviará.
  async vistaPreviaDespido(datos = {}) {
    const { personaId, motivo, fecha, descripcion } = datos ?? {};
    exigirUuid(personaId, "personaId");
    if (typeof motivo !== "string" || motivo.trim() === "") {
      throw new ErrorNegocio("motivo es obligatorio.", 400);
    }
    if (!esFechaISOValida(fecha)) {
      throw new ErrorNegocio("fecha debe tener formato YYYY-MM-DD.", 400);
    }
    const { rows } = await this.db.query(queries.findPersonaParaCorreo, [personaId]);
    const persona = rows[0];
    if (!persona) {
      throw new ErrorNegocio("La persona no existe.", 404);
    }
    let destinatario = null;
    try {
      destinatario = validarCorreo(persona.email, { opcional: true });
    } catch {
      destinatario = null;
    }
    const mensaje = plantillaCorreoService.construir("DESPIDO", {
      nombre: nombreDe(persona),
      motivo,
      fecha,
      nota: descripcion ?? null,
      contacto: process.env.EMPRESA_CONTACTO_RRHH || "Departamento de Recursos Humanos",
    });
    return {
      destinatario,
      asunto: mensaje.asunto,
      texto: mensaje.texto,
      html: cuerpoHtml(mensaje.texto, mensaje.asunto),
    };
  }

  // Una sola consulta para toda la página: el front no hace N llamadas.
  async estadoPorReferencia(tipo, ids = []) {
    if (!REFERENCIAS.has(tipo)) {
      throw new ErrorNegocio("tipo no es válido.", 400);
    }
    if (!Array.isArray(ids) || ids.length > 200) {
      throw new ErrorNegocio("ids debe tener como máximo 200 elementos.", 400);
    }
    const validos = ids.map((id) => exigirUuid(id, "ids"));
    if (validos.length === 0) {
      return {};
    }
    const referenciaTipo = tipo === "RECIBO_PAGO" ? "RECIBO" : tipo;
    const { rows } = await this.db.query(queries.correosPorReferencia, [
      referenciaTipo,
      validos,
    ]);
    return rows.reduce((resultado, fila) => {
      if (!resultado[fila.referencia_id]) {
        resultado[fila.referencia_id] = {
          estado: fila.estado,
          destinatario: fila.destinatario,
          enviado_en: fila.enviado_en,
          ultimo_error: fila.ultimo_error,
          notificacionId: fila.id,
        };
      }
      return resultado;
    }, {});
  }

  // Recupera pagos a los que no se les envió recibo (o se agregó el correo
  // después). Respeta la idempotencia por referencia y estado.
  async encolarRecibosPeriodo(periodoId) {
    exigirUuid(periodoId, "periodoId");
    const creadoPor = usuarioIdDeSesion(this.req);
    const { rows: recibos } = await this.db.query(
      queries.findRecibosParaCorreoPorPeriodo,
      [periodoId],
    );
    const etiquetaPeriodo = String(
      recibos[0]?.descripcion ||
        [recibos[0]?.fecha_inicio, recibos[0]?.fecha_fin].filter(Boolean).join(" al ") ||
        "período",
    )
      .trim()
      .slice(0, 170);

    return this.db.transaction(async (cliente) => {
      let encolados = 0;
      let omitidos = 0;
      for (const recibo of recibos) {
        if (!esCorreoValido(recibo.email)) {
          omitidos += 1;
          continue;
        }
        const { rows: previos } = await cliente.query(queries.correosPorReferencia, [
          "RECIBO",
          [recibo.id],
        ]);
        if (previos.some((previo) => previo.estado !== "FALLIDO")) {
          omitidos += 1;
          continue;
        }
        const mensaje = plantillaCorreoService.construir("RECIBO_PAGO", {
          nombre: nombreDe(recibo),
          periodo: etiquetaPeriodo,
          fechaPago: recibo.fecha_pago ? aFechaISO(recibo.fecha_pago) : "",
          monto: monto(recibo.monto_total),
          metodoPago: METODOS_PAGO_TEXTO[recibo.metodo_pago] ?? recibo.metodo_pago ?? "",
        });
        const encolado = await notificacionService.encolar(cliente, {
          tipo: "RECIBO_PAGO",
          destinatario: recibo.email,
          asunto: mensaje.asunto,
          cuerpo: mensaje.texto,
          referenciaTipo: "RECIBO",
          referenciaId: recibo.id,
          periodoId,
          personaId: recibo.persona_id,
          creadoPor,
        });
        if (encolado) {
          encolados += 1;
        } else {
          omitidos += 1;
        }
      }
      return { encolados, omitidos };
    });
  }

  async enviarPendientes(periodoId = null) {
    return this.procesar({ periodoId });
  }

  async reintentar(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) {
      throw new ErrorNegocio("ids debe tener entre 1 y 200 elementos.", 400);
    }
    const validos = ids.map((id) => exigirUuid(id, "ids"));
    const { rows } = await this.db.query(queries.reintentarCorreosPorIds, [validos]);
    const resultado = await correoWorker.procesarAhora({ ids: validos });
    return { reencolados: rows.length, ...resultado };
  }

  async enviarPrueba(destinatario) {
    if (!esSuperusuario(this.req)) {
      throw new ErrorNegocio("Solo un Superusuario puede enviar correos de prueba.", 403);
    }
    const correo = validarCorreo(destinatario);
    const texto =
      "Este es un correo de prueba del sistema de nómina Onyx. " +
      "Si lo recibiste, la configuración de envío funciona correctamente.";
    try {
      await correoService.enviar({
        destinatario: correo,
        asunto: "Correo de prueba — Onyx Nómina",
        texto,
        html: cuerpoHtml(texto, "Correo de prueba — Onyx Nómina"),
        adjuntos: [],
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: sanearError(error) };
    }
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
    // La referencia es el despido, no un UUID nuevo: así el estado se consulta
    // con estadoPorReferencia('DESPIDO', [despidoId]) y no se duplica el aviso.
    const { rows: previos } = await this.db.query(queries.correosPorReferencia, [
      "DESPIDO",
      [despidoId],
    ]);
    const vigente = previos.find((previo) => previo.estado !== "FALLIDO");
    if (vigente) {
      return {
        id: despidoId,
        notificacionId: vigente.id,
        destinatario: vigente.destinatario ?? destinatario,
        asunto: vigente.asunto ?? mensaje.asunto,
        reutilizado: true,
      };
    }

    return this.db.transaction(async (cliente) => {
      const notificacionId = await notificacionService.encolar(
        cliente,
        {
          tipo: "DESPIDO",
          destinatario,
          asunto: mensaje.asunto,
          cuerpo: mensaje.texto,
          referenciaTipo: "DESPIDO",
          referenciaId: despidoId,
          personaId: despido.persona_id,
          creadoPor,
        },
        null,
        { devolverId: true },
      );
      if (!notificacionId) {
        throw new ErrorNegocio("No se pudo encolar el correo.", 409);
      }
      return {
        id: despidoId,
        notificacionId: typeof notificacionId === "string" ? notificacionId : null,
        destinatario,
        asunto: mensaje.asunto,
      };
    });
  }
}

export { Correo };
