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
    if (texto === queries.findCorreoPorIdDetalle) {
      return { rows: [{ id: CORREO, destinatario: "ana@ejemplo.test" }] };
    }
    if (texto === queries.correosPorReferencia) {
      return {
        rows: [
          {
            id: CORREO,
            referencia_id: params[1][0],
            estado: correoEstado,
            destinatario: "ana@ejemplo.test",
            asunto: "Notificación de despido — Luis Gómez",
            enviado_en: null,
            ultimo_error: null,
          },
        ],
      };
    }
    if (texto === queries.reintentarCorreosPorIds) {
      return { rows: params[0].map((id) => ({ id })) };
    }
    if (texto === queries.findRecibosParaCorreoPorPeriodo) {
      return {
        rows: [
          {
            id: "55555555-5555-4555-8555-555555555555",
            persona_id: PERSONA,
            cedula: "V-1",
            primer_nombre: "Ana",
            primer_apellido: "Díaz",
            email: "ana@ejemplo.test",
            monto_total: "100.00",
            estado: "PAGADO",
            fecha_pago: "2026-11-30",
            metodo_pago: "TRANSFERENCIA",
            descripcion: "Quincena de noviembre",
          },
          {
            id: "66666666-6666-4666-8666-666666666666",
            persona_id: "88888888-8888-4888-8888-888888888888",
            cedula: "V-2",
            primer_nombre: "Luis",
            primer_apellido: "Gómez",
            email: null,
            monto_total: "200.00",
            estado: "PAGADO",
            fecha_pago: "2026-11-30",
            metodo_pago: "EFECTIVO",
          },
        ],
      };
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

test("listar traduce RECUPERACION al enum de la BD y normaliza la salida", async () => {
  const llamadas = [];
  const db = {
    llamadas,
    query: async (texto, params = []) => {
      llamadas.push({ texto, params });
      if (texto === queries.listarCorreos) {
        return {
          rows: [{ id: CORREO, tipo: "RECUPERACION_CLAVE", intentos: "2" }],
        };
      }
      if (texto === queries.contarCorreos) {
        return { rows: [{ total: 1 }] };
      }
      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };

  const resultado = await crearBo(db).listar({ tipo: "RECUPERACION" });
  assert.equal(llamadas[0].params[0], "RECUPERACION_CLAVE");
  assert.equal(resultado.correos[0].tipo, "RECUPERACION");
  assert.equal(resultado.correos[0].intentos, 2);
});

test("listar acepta AVISO y lo conserva", async () => {
  const db = crearDb();
  await crearBo(db).listar({ tipo: "AVISO" });
  assert.equal(db.llamadas[0].params[0], "AVISO");
});

test("estado no expone secretos", async () => {
  const estado = await crearBo(crearDb()).estado();
  assert.ok("proveedor" in estado);
  assert.equal(typeof estado.workerActivo, "boolean");
  assert.ok("remitente" in estado);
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

test("enviarCorreoDespido usa el despido como referencia y no duplica el aviso", async () => {
  const db = crearDb();
  const resultado = await crearBo(db).enviarCorreoDespido(ID, "Entregar credenciales");
  assert.equal(resultado.destinatario, "luis@ejemplo.test");
  assert.match(resultado.asunto, /Notificación de culminación laboral/);
  const insercion = db.llamadas.find((llamada) =>
    llamada.texto.includes("INSERT INTO notificacion_correo"),
  );
  assert.equal(insercion.params[7], "DESPIDO");
  assert.equal(insercion.params[4], ID);
  assert.equal(insercion.params[9], PERSONA);
  assert.equal(insercion.params[10], ID);
  assert.equal(resultado.id, ID);
});

test("el resumen del centro incluye proveedor y contadores", async () => {
  const resumen = await crearBo(crearDb()).resumen();
  assert.equal("proveedor" in resumen, true);
  assert.equal("configurado" in resumen, true);
  assert.equal(resumen.pendientes, 3);
  assert.equal(resumen.enviando, 0);
});

test("la vista previa de pago cuenta quién tiene correo sin encolar", async () => {
  const db = crearDb();
  const vista = await crearBo(db).vistaPreviaPagoPeriodo(PERIODO);
  assert.equal(vista.total, 2);
  assert.equal(vista.conCorreo, 1);
  assert.equal(vista.sinCorreo, 1);
  assert.equal(db.llamadas.some((llamada) => llamada.texto.includes("INSERT INTO")), false);
});

test("resumenPeriodo devuelve quién no tiene correo con su recibo", async () => {
  const resumen = await crearBo(crearDb()).resumenPeriodo(PERIODO);
  assert.equal(resumen.total, 2);
  assert.equal(resumen.enviados, 2);
  assert.deepEqual(
    resumen.sinCorreo.map((item) => item.reciboId),
    ["66666666-6666-4666-8666-666666666666"],
  );
});

test("estadoPorReferencia devuelve un mapa por id de recibo o despido", async () => {
  const estado = await crearBo(crearDb()).estadoPorReferencia("DESPIDO", [ID]);
  assert.equal(estado[ID].estado, "FALLIDO");
  assert.equal(estado[ID].notificacionId, CORREO);
  await assert.rejects(
    crearBo(crearDb()).estadoPorReferencia("OTRO", [ID]),
    (error) => error instanceof ErrorNegocio && error.status === 400,
  );
});

test("ver expone el detalle de un correo", async () => {
  const correo = await crearBo(crearDb()).ver(CORREO);
  assert.equal(correo.destinatario, "ana@ejemplo.test");
});

test("enviarPrueba exige Superusuario", async () => {
  await assert.rejects(
    crearBo(crearDb()).enviarPrueba("prueba@ejemplo.test"),
    (error) => error instanceof ErrorNegocio && error.status === 403,
  );
  const superusuario = new Correo(
    crearDb(),
    crearReq({ userID: ID, detallesPerfiles: [{ nombre: "Superusuario" }] }),
  );
  const resultado = await superusuario.enviarPrueba("prueba@ejemplo.test");
  assert.equal(typeof resultado.ok, "boolean");
});
