import { queries } from "./loader.js";
import { queries as sessionQueries } from "../Session/loader.js";
import { ErrorNegocio } from "../../errors/ErrorNegocio.js";
import { textoService } from "../../services/TextoService.js";
import { usuarioIdDeSesion } from "./_scope.js";
import { aFechaISO, esFechaISOValida } from "./_fechas.js";
import {
  notificacionService,
  validarCorreo,
} from "../../services/NotificacionService.js";

const ESTADOS = new Set(["ACTIVO", "INACTIVO", "TODOS"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// node-pg entrega DATE como Date a medianoche local; el contrato del API es
// "YYYY-MM-DD". Se normaliza en el borde para que el front no reciba una hora.
const normalizarFechas = (fila, campos) => {
  if (!fila) {
    return fila;
  }
  const copia = { ...fila };
  for (const campo of campos) {
    if (copia[campo] != null) {
      copia[campo] = aFechaISO(copia[campo]);
    }
  }
  return copia;
};

// Registro laboral: personas con su contrato y su despido. El despido es la
// única operación que escribe, y lo hace en una transacción que deja el
// sistema coherente (contrato, persona, usuario, tokens y sesiones).
export class Employee {
  #db;

  #req;

  constructor(db, req) {
    this.#db = db;
    this.#req = req;
  }

  #exigirPersonaId = (personaId) => {
    if (typeof personaId !== "string" || !UUID.test(personaId.trim())) {
      throw new ErrorNegocio("persona_id debe ser un UUID válido.", 400);
    }
    return personaId.trim();
  };

  #exigirPersona = async (personaId) => {
    const { rows } = await this.#db.query(queries.findPersonaRegistro, [personaId]);
    const persona = rows[0];
    if (!persona) {
      throw new ErrorNegocio("La persona no existe.", 404);
    }
    return persona;
  };

  async listar(estado = "TODOS") {
    const filtro = estado ?? "TODOS";
    if (!ESTADOS.has(filtro)) {
      throw new ErrorNegocio("estado debe ser ACTIVO, INACTIVO o TODOS.", 400);
    }
    const { rows } = await this.#db.query(queries.listarPersonasRegistro, [filtro]);
    return rows.map((fila) =>
      normalizarFechas(fila, ["fecha_inicio", "fecha_fin", "fecha_despido"]),
    );
  }

  async ver(personaId) {
    const id = this.#exigirPersonaId(personaId);
    const persona = await this.#exigirPersona(id);
    const [contratos, despidos] = await Promise.all([
      this.#db.query(queries.findContratosDePersona, [id]),
      this.#db.query(queries.findDespidosDePersona, [id]),
    ]);
    return {
      persona: normalizarFechas(persona, ["fecha_nacimiento"]),
      contratos: contratos.rows.map((fila) =>
        normalizarFechas(fila, ["fecha_inicio", "fecha_fin"]),
      ),
      despidos: despidos.rows.map((fila) =>
        normalizarFechas(fila, ["fecha_despido"]),
      ),
    };
  }

  async listarDespidos() {
    const { rows } = await this.#db.query(queries.listarDespidosRegistro);
    return rows.map((fila) =>
      normalizarFechas(fila, ["fecha_despido", "contrato_inicio", "contrato_fin"]),
    );
  }

  async listarMotivos() {
    const { rows } = await this.#db.query(queries.listarMotivosDespido);
    return rows.map((fila) => fila.motivo);
  }

  async despedir(personaId, motivo, fecha, descripcion = null) {
    const id = this.#exigirPersonaId(personaId);

    const motivos = await this.listarMotivos();
    if (!motivos.includes(motivo)) {
      throw new ErrorNegocio(
        `motivo debe ser uno de: ${motivos.join(", ")}.`,
        400,
      );
    }
    if (!esFechaISOValida(fecha)) {
      throw new ErrorNegocio(
        "fecha debe ser una fecha real con formato YYYY-MM-DD.",
        400,
      );
    }
    if (fecha > aFechaISO(new Date())) {
      throw new ErrorNegocio("La fecha del despido no puede ser futura.", 400);
    }
    const nota = textoService.opcional(descripcion, "descripcion", 250);
    const registradoPor = usuarioIdDeSesion(this.#req);

    return this.#db.transaction(async (cliente) => {
      // Orden de bloqueo fijo: persona y después contrato, para no
      // interbloquear con otra operación que toque las mismas filas.
      const { rows: personas } = await cliente.query(
        queries.findPersonaForUpdate,
        [id],
      );
      const persona = personas[0];
      if (!persona) {
        throw new ErrorNegocio("La persona no existe.", 404);
      }
      if (persona.estado !== "ACTIVO") {
        throw new ErrorNegocio("La persona ya está inactiva.", 409);
      }

      const { rows: contratos } = await cliente.query(
        queries.findContratoVigenteForUpdate,
        [id],
      );
      const contrato = contratos[0];
      if (!contrato) {
        throw new ErrorNegocio(
          "La persona no tiene un contrato vigente.",
          409,
        );
      }

      const inicioContrato = aFechaISO(contrato.fecha_inicio);
      if (inicioContrato && fecha < inicioContrato) {
        throw new ErrorNegocio(
          "La fecha del despido no puede ser anterior al inicio del contrato.",
          400,
        );
      }

      const { rows: existentes } = await cliente.query(
        queries.findDespidoPorContrato,
        [contrato.id],
      );
      if (existentes[0]) {
        throw new ErrorNegocio(
          "El contrato ya tiene un despido registrado.",
          409,
        );
      }

      const { rows: insertados } = await cliente.query(queries.insertDespido, [
        id,
        contrato.id,
        motivo,
        fecha,
        nota,
        registradoPor,
      ]);

      const { rows: contratoFinal } = await cliente.query(
        queries.finalizarContrato,
        [contrato.id, fecha],
      );
      await cliente.query(queries.inactivarPersona, [id]);
      const { rows: usuarios } = await cliente.query(
        queries.desactivarUsuarioDePersona,
        [id],
      );
      const usuario = usuarios[0];

      let tokensRevocados = 0;
      let sesionesCerradas = 0;
      if (usuario) {
        const tokens = await cliente.query(sessionQueries.revokeAllUserTokens, [
          usuario.id,
        ]);
        tokensRevocados = tokens.rowCount ?? 0;

        const sesiones = await cliente.query(
          sessionQueries.borrarSesionesDeUsuario,
          [usuario.id],
        );
        sesionesCerradas = sesiones.rowCount ?? 0;
      }

      const nombre = [persona.primer_nombre, persona.primer_apellido]
        .filter(Boolean)
        .join(" ");
      let destinatario = null;
      try {
        destinatario = validarCorreo(persona.email, { opcional: true });
      } catch {
        console.warn("Correo de la persona no válido; no se encola el aviso.");
      }
      const asunto = `Notificación de despido — ${nombre}`.slice(0, 200);
      const cuerpo = [
        `Estimado/a ${nombre}:`,
        "",
        "Se le notifica que su relación laboral ha finalizado.",
        `Motivo: ${motivo}`,
        `Fecha de despido: ${fecha}`,
        nota ? `Observaciones: ${nota}` : null,
        "",
        "Atentamente,",
        "Departamento de Recursos Humanos",
      ]
        .filter((linea) => linea !== null)
        .join("\n");

      const correoEncolado = await notificacionService.encolar(cliente, {
        tipo: "DESPIDO",
        destinatario,
        asunto,
        cuerpo,
        referenciaId: insertados[0].id,
      });

      return {
        despido: normalizarFechas(insertados[0], ["fecha_despido"]),
        contrato: normalizarFechas(contratoFinal[0], ["fecha_fin"]),
        usuarioDesactivado: Boolean(usuario),
        sesionesCerradas,
        tokensRevocados,
        correoEncolado,
      };
    });
  }
}
