import { test } from "node:test";
import assert from "node:assert/strict";
import { Correo } from "../src/bo/Payroll/Correo.js";
import { queries } from "../src/bo/Payroll/loader.js";
import { ErrorNegocio } from "../src/errors/ErrorNegocio.js";
import { crearReq } from "./helpers.js";

const ID = "11111111-1111-4111-8111-111111111111";
const PERSONA = "22222222-2222-4222-8222-222222222222";
const PERIODO = "33333333-3333-4333-8333-333333333333";
const CORREO = "44444444-4444-4444-8444-444444444444";

const crearDb = ({ correoEstado = "FALLIDO", emailDuplicado = false } = {}) => ({
  llamadas: [],
  query: async function (texto, params = []) {
    this.llamadas.push({ texto, params });
    if (texto.startsWith("SAVEPOINT") || texto.startsWith("RELEASE")) {
      return { rows: [] };
    }
    if (texto === queries.listarCorreos) {
      return { rows: [{ id: CORREO, estado: correoEstado }] };
    }
    if (texto === queries.contarCorreos) {
      return { rows: [{ total: 1 }] };
    }
    if (texto === queries.resumenCorreos) {
      return { rows: [{ estado: "PENDIENTE", total: 3 }] };
    }
    if (texto === queries.resumenCorreosPorPeriodo) {
      return { rows: [{ periodo_id: PERIODO, estado: "ENVIADO", total: 2 }] };
    }
    if (texto === queries.findCorreoPorId) {
      return { rows: [{ id: CORREO, estado: correoEstado }] };
    }
    if (texto === queries.reenviarCorreo) {
      return { rows: [{ id: CORREO, estado: "PENDIENTE" }] };
    }
    if (texto === queries.findPersonaParaCorreo) {
      return { rows: [{ id: PERSONA, email: "ana@ejemplo.test" }] };
    }
    if (texto === queries.actualizarEmailPersona) {
      if (emailDuplicado) {
        const error = new Error("duplicado");
        error.code = "23505";
        throw error;
      }
      return { rows: [{ id: PERSONA, email: params[1] }] };
    }
    if (texto === queries.findDespidoParaCorreo) {
      return {
        rows: [
          {
            id: ID,
            persona_id: PERSONA,
            motivo: "RENUNCIA",
            fecha_despido: "2026-11-30",
            email: "luis@ejemplo.test",
            primer_nombre: "Luis",
            primer_apellido: "Gómez",
          },
        ],
      };
    }
    if (texto.includes("INSERT INTO notificacion_correo")) {
      return { rows: [{ id: "not-1" }] };
    }
    if (texto === "BEGIN" || texto === "COMMIT" || texto === "ROLLBACK") {
      return { rows: [] };
    }
    throw new Error(`Consulta no simulada: ${texto}`);
  },
  transaction: async function (fn) {
    await this.query("BEGIN");
    try {
      const resultado = await fn(this);
      await this.query("COMMIT");
      return resultado;
    } catch (error) {
      await this.query("ROLLBACK");
      throw error;
    }
  },
});

const crearBo = (db) => new Correo(db, crearReq({ userID: ID }));

test("listar valida los filtros y devuelve total", async () => {
  const db = crearDb();
  const resultado = await crearBo(db).listar({ tipo: "RECIBO_PAGO", limite: 5 });
  assert.equal(resultado.total, 1);
  assert.equal(resultado.correos.length, 1);
  assert.deepEqual(db.llamadas[0].params.slice(0, 5), [
    "RECIBO_PAGO", null, null, null, null,
  ]);

  await assert.rejects(
    crearBo(db).listar({ estado: "DESCONOCIDO" }),
    (error) => error instanceof ErrorNegocio && error.status === 400,
  );
  await assert.rejects(
    crearBo(db).listar({ periodoId: "no-uuid" }),
    (error) => error instanceof ErrorNegocio && error.status === 400,
  );
});

test("estado no expone secretos", async () => {
  const estado = await crearBo(crearDb()).estado();
  assert.ok("proveedor" in estado);
  assert.equal(JSON.stringify(estado).includes("CORREO_API_KEY"), false);
});

test("resumen agrupa por estado y por período", async () => {
  const resumen = await crearBo(crearDb()).resumen({ periodoId: PERIODO });
  assert.equal(resumen.totales.PENDIENTE, 3);
  assert.equal(resumen.total ?? resumen.totales.ENVIADO, 0);
  assert.equal(resumen.periodo.ENVIADO, 2);
  assert.equal(resumen.porPeriodo[0].periodoId, PERIODO);
});

test("reenviar solo permite correos enviados o fallidos", async () => {
  const db = crearDb({ correoEstado: "PENDIENTE" });
  await assert.rejects(
    crearBo(db).reenviar(CORREO),
    (error) => error instanceof ErrorNegocio && error.status === 409,
  );
  const db2 = crearDb();
  const reenviado = await crearBo(db2).reenviar(CORREO);
  assert.equal(reenviado.estado, "PENDIENTE");
});

test("plantillas y vista previa no tocan la base", async () => {
  const db = crearDb();
  const plantillas = await crearBo(db).plantillas();
  assert.equal(plantillas.length, 3);
  const vista = await crearBo(db).vistaPrevia("RECIBO_PAGO", { nombre: "Ana" });
  assert.match(vista.texto, /Ana/);
  assert.equal(db.llamadas.length, 0);
});

test("actualizarEmail valida el correo y traduce el duplicado", async () => {
  const actualizado = await crearBo(crearDb()).actualizarEmail(PERSONA, "nuevo@ejemplo.test");
  assert.equal(actualizado.persona.email, "nuevo@ejemplo.test");

  await assert.rejects(
    crearBo(crearDb()).actualizarEmail(PERSONA, "no-es-correo"),
    (error) => error instanceof ErrorNegocio && error.status === 400,
  );
  await assert.rejects(
    crearBo(crearDb({ emailDuplicado: true })).actualizarEmail(PERSONA, "otro@ejemplo.test"),
    (error) => error instanceof ErrorNegocio && error.status === 409,
  );
});

test("enviarCorreoDespido encola con referencia de reenvío", async () => {
  const db = crearDb();
  const resultado = await crearBo(db).enviarCorreoDespido(ID, "Entregar credenciales");
  assert.equal(resultado.destinatario, "luis@ejemplo.test");
  assert.match(resultado.asunto, /Notificación de despido/);
  const insercion = db.llamadas.find((llamada) =>
    llamada.texto.includes("INSERT INTO notificacion_correo"),
  );
  assert.equal(insercion.params[7], "DESPIDO_REENVIO");
  assert.equal(insercion.params[9], PERSONA);
  assert.equal(insercion.params[10], ID);
});
