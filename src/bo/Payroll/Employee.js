import { queries } from "./loader.js";
import { queries as sessionQueries } from "../Session/loader.js";
import { BusinessError } from "../../errors/BusinessError.js";
import { textoService } from "../../services/TextService.js";
import { userIdDeSesion } from "./_scope.js";
import { aFechaISO, esFechaISOValida } from "./_dates.js";
import {
  destinatariosUnicos,
  notificacionService,
  validarEmail,
} from "../../services/NotificationService.js";
import { plantillaEmailService } from "../../services/PlantillaEmailService.js";
import { Email } from "./Email.js";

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
      throw new BusinessError("persona_id debe ser un UUID válido.", 400);
    }
    return personaId.trim();
  };

  #exigirPersona = async (personaId) => {
    const { rows } = await this.#db.query(queries.findPersonaRegistro, [personaId]);
    const persona = rows[0];
    if (!persona) {
      throw new BusinessError("La persona no existe.", 404);
    }
    return persona;
  };

  async listar(estado = "TODOS") {
    const filtro = estado ?? "TODOS";
    if (!ESTADOS.has(filtro)) {
      throw new BusinessError("estado debe ser ACTIVO, INACTIVO o TODOS.", 400);
    }
    const { rows } = await this.#db.query(queries.listarPersonasRegistro, [filtro]);
    return rows.map((fila) =>
      normalizarFechas(fila, ["fecha_inicio", "fecha_fin", "fecha_termination"]),
    );
  }

  async ver(personaId) {
    const id = this.#exigirPersonaId(personaId);
    const persona = await this.#exigirPersona(id);
    const [contratos, terminations] = await Promise.all([
      this.#db.query(queries.findContratosDePersona, [id]),
      this.#db.query(queries.findDespidosDePersona, [id]),
    ]);
    return {
      persona: normalizarFechas(persona, ["fecha_nacimiento"]),
      contratos: contratos.rows.map((fila) =>
        normalizarFechas(fila, ["fecha_inicio", "fecha_fin"]),
      ),
      terminations: terminations.rows.map((fila) =>
        normalizarFechas(fila, ["fecha_termination"]),
      ),
    };
  }

  async listarDespidos() {
    const { rows } = await this.#db.query(queries.listarDespidosRegistro);
    return rows.map((fila) =>
      normalizarFechas(fila, ["fecha_termination", "contrato_inicio", "contrato_fin"]),
    );
  }

  async listarMotivos() {
    const { rows } = await this.#db.query(queries.listarMotivosDespido);
    return rows.map((fila) => fila.motivo);
  }

  async despedir(
    personaId,
    motivo,
    fecha,
    descripcion = null,
    options = {},
  ) {
    const id = this.#exigirPersonaId(personaId);
    const enviarEmail = options?.enviarEmail !== false;
    // El aviso al resto del personal es opt-in: despedir a alguien no
    // autoriza a divulgarlo a los demás empleados por defecto.
    const enviarAvisoColectivo =
      enviarEmail && options?.enviarAvisoColectivo === true;
    const emailDestino =
      options?.emailDestino == null || options.emailDestino === ""
        ? null
        : validarEmail(options.emailDestino);

    const motivos = await this.listarMotivos();
    if (!motivos.includes(motivo)) {
      throw new BusinessError(
        `motivo debe ser uno de: ${motivos.join(", ")}.`,
        400,
      );
    }
    if (!esFechaISOValida(fecha)) {
      throw new BusinessError(
        "fecha debe ser una fecha real con formato YYYY-MM-DD.",
        400,
      );
    }
    if (fecha > aFechaISO(new Date())) {
      throw new BusinessError("La fecha del termination no puede ser futura.", 400);
    }
    const nota = textoService.opcional(descripcion, "descripcion", 250);
    const registradoPor = userIdDeSesion(this.#req);

    return this.#db.transaction(async (cliente) => {
      // Orden de bloqueo fijo: persona y después contrato, para no
      // interbloquear con otra operación que toque las mismas filas.
      const { rows: personas } = await cliente.query(
        queries.findPersonaForUpdate,
        [id],
      );
      const persona = personas[0];
      if (!persona) {
        throw new BusinessError("La persona no existe.", 404);
      }
      if (persona.estado !== "ACTIVO") {
        throw new BusinessError("La persona ya está inactiva.", 409);
      }

      const { rows: contratos } = await cliente.query(
        queries.findContratoVigenteForUpdate,
        [id],
      );
      const contrato = contratos[0];
      if (!contrato) {
        throw new BusinessError(
          "La persona no tiene un contrato vigente.",
          409,
        );
      }

      // Si RRHH escribió un email para alguien que no tenía, se guarda en
      // la misma transacción: si falla cualquier paso del despido, se revierte.
      let emailGuardado = null;
      if (emailDestino) {
        let emailValido = null;
        try {
          emailValido = validarEmail(persona.email, { opcional: true });
        } catch {
          emailValido = null;
        }
        if (!emailValido) {
          try {
            const { rows } = await cliente.query(queries.actualizarEmailPersona, [
              id,
              emailDestino,
            ]);
            emailGuardado = emailDestino;
            persona.email = rows?.[0]?.email ?? emailDestino;
          } catch (error) {
            if (error?.code === "23505") {
              throw new BusinessError("Ese email ya está registrado.", 409);
            }
            throw error;
          }
        }
      }

      const inicioContrato = aFechaISO(contrato.fecha_inicio);
      if (inicioContrato && fecha < inicioContrato) {
        throw new BusinessError(
          "La fecha del termination no puede ser anterior al inicio del contrato.",
          400,
        );
      }

      const { rows: existentes } = await cliente.query(
        queries.findDespidoPorContrato,
        [contrato.id],
      );
      if (existentes[0]) {
        throw new BusinessError(
          "El contrato ya tiene un termination registrado.",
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
      const { rows: users } = await cliente.query(
        queries.desactivarUsuarioDePersona,
        [id],
      );
      const user = users[0];

      let tokensRevocados = 0;
      let sessionesCerradas = 0;
      if (user) {
        const tokens = await cliente.query(sessionQueries.revokeAllUserTokens, [
          user.id,
        ]);
        tokensRevocados = tokens.rowCount ?? 0;

        const sessiones = await cliente.query(
          sessionQueries.borrarSesionesDeUsuario,
          [user.id],
        );
        sessionesCerradas = sessiones.rowCount ?? 0;
      }

      const nombre = [persona.primer_nombre, persona.primer_apellido]
        .filter(Boolean)
        .join(" ");
      const terminationId = insertados[0].id;
      let destinatario = null;
      try {
        destinatario = validarEmail(persona.email, { opcional: true });
      } catch {
        console.warn("Email de la persona no válido; no se encola el aviso.");
      }

      let emailEncolado = false;
      let notificacionId = null;
      if (enviarEmail && destinatario) {
        const mensaje = plantillaEmailService.construir("DESPIDO", {
          nombre,
          motivo,
          fecha,
          nota,
          contacto: process.env.EMPRESA_CONTACTO_RRHH || "Departamento de Recursos Humanos",
        });
        notificacionId = await notificacionService.encolar(
          cliente,
          {
            tipo: "DESPIDO",
            destinatario,
            asunto: mensaje.asunto,
            cuerpo: mensaje.texto,
            referenciaTipo: "DESPIDO",
            referenciaId: terminationId,
            personaId: id,
            creadoPor: registradoPor,
          },
          null,
          { devolverId: true },
        );
        emailEncolado = Boolean(notificacionId);
      }

      let avisoColectivo = { destinatarios: 0, encolados: 0, omitidos: 0 };
      if (enviarAvisoColectivo) {
        try {
          const { rows } = await cliente.query(
            queries.destinatariosAvisoColectivo,
            [id],
          );
          const destinatarios = destinatariosUnicos(rows, id);
          const datosAviso = {
            nombre: nombre || "equipo",
            empleado: nombre || "la persona indicada",
            motivo,
            fecha,
            nota,
            contacto:
              process.env.EMPRESA_CONTACTO_RRHH ||
              "Departamento de Recursos Humanos",
          };
          const enviados = await notificacionService.encolarColectivo(cliente, {
            destinatarios,
            tipo: "DESPIDO",
            referenciaTipo: "DESPIDO_AVISO",
            referenciaId: terminationId,
            creadoPor: registradoPor,
            construirMensaje: (destinatario) =>
              plantillaEmailService.construir("AVISO_DESPIDO", {
                ...datosAviso,
                nombre: destinatario.nombre || "equipo",
              }),
          });
          avisoColectivo = {
            destinatarios: destinatarios.length,
            ...enviados,
          };
        } catch (error) {
          // El despido ya quedó registrado: un problema del aviso colectivo
          // no debe dejar la baja a medias ni revertir el email individual.
          console.error("No se pudo preparar el aviso colectivo de termination:", {
            motivo: error?.message ?? error,
          });
        }
      }

      const estadoEmail = !enviarEmail
        ? "NO_SOLICITADO"
        : emailEncolado
          ? "ENCOLADO"
          : "OMITIDO_SIN_CORREO";

      return {
        avisoColectivo,
        termination: normalizarFechas(insertados[0], ["fecha_termination"]),
        contrato: normalizarFechas(contratoFinal[0], ["fecha_fin"]),
        userDesactivado: Boolean(user),
        sessionesCerradas,
        tokensRevocados,
        emailEncolado,
        email: {
          estado: estadoEmail,
          destinatario: enviarEmail ? destinatario : null,
          notificacionId: emailEncolado && typeof notificacionId === "string" ? notificacionId : null,
          terminationId,
        },
      };
    });
  }

  // Estos dos métodos viven en Employee para que el front pueda corregir un
  // email o reenviar un despido antiguo desde la ficha de la persona.
  async actualizarEmail(personaId, email) {
    return new Email(this.#db, this.#req).actualizarEmail(personaId, email);
  }

  async enviarEmailDespido(terminationId) {
    return new Email(this.#db, this.#req).enviarEmailDespido(terminationId);
  }
}
