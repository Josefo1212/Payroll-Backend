import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CorreoWorker,
  SQL_RECUPERAR,
  SQL_RECLAMAR,
  SQL_MARCAR,
  SQL_CONTAR,
} from "../src/services/CorreoWorker.js";
import { queries } from "../src/bo/Payroll/loader.js";
import { reciboPdfService } from "../src/services/ReciboPdfService.js";

const CORREO = {
  id: "99999999-9999-4999-8999-999999999999",
  tipo: "RECIBO_PAGO",
  destinatario: "luis@ejemplo.test",
  asunto: "Recibo de pago",
  cuerpo: "Neto 100.00",
  referencia_tipo: "RECIBO",
  referencia_id: "55555555-5555-4555-8555-555555555555",
  periodo_id: "33333333-3333-4333-8333-333333333333",
  intentos: 1,
};

const crearServicio = ({
  fallar = false,
  adjuntarPdf = true,
  maxIntentos = 5,
} = {}) => ({
  config: {
    proveedor: "consola",
    configurado: true,
    lote: 10,
    intervaloMs: 10_000,
    maxIntentos,
    adjuntarPdf,
  },
  marcarWorker: () => {},
  enviar: async (mensaje) => {
    if (fallar) {
      throw new Error("SMTP pass=secreto123 https://user:clave@smtp.test/x");
    }
    mensajes.push(mensaje);
    return { proveedor: "consola" };
  },
});

let mensajes = [];

const crearDb = ({ correos = [CORREO], recibo = true } = {}) => {
  const llamadas = [];
  const marcados = [];
  const db = {
    llamadas,
    marcados,
    query: async (texto, params = []) => {
      llamadas.push({ texto, params });
      if (texto === SQL_RECUPERAR) {
        return { rows: [], rowCount: 0 };
      }
      if (texto === SQL_RECLAMAR) {
        return { rows: correos.map((correo) => ({ ...correo })) };
      }
      if (texto === SQL_MARCAR) {
        marcados.push(params);
        return { rows: [] };
      }
      if (texto === SQL_CONTAR) {
        return { rows: [{ estado: "PENDIENTE", total: 0 }] };
      }
      if (texto === queries.findReciboPorId) {
        return {
          rows: recibo
            ? [{ id: CORREO.referencia_id, periodo_id: CORREO.periodo_id, cedula: "V-1" }]
            : [],
        };
      }
      if (texto === queries.findDetallePorRecibo || texto === queries.findPeriodoById) {
        return { rows: [] };
      }
      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };
  return db;
};

test("el reclamo limita el lote y bloquea filas con SKIP LOCKED", () => {
  assert.match(SQL_RECLAMAR, /LIMIT \$1/);
  assert.match(SQL_RECLAMAR, /FOR UPDATE SKIP LOCKED/);
  assert.match(SQL_RECUPERAR, /interval '5 minutes'/);
});

test("SQL_MARCAR castea el enum de estado para PostgreSQL", () => {
  assert.match(SQL_MARCAR, /estado = \$2::estado_notificacion/);
  assert.match(SQL_MARCAR, /\$2::estado_notificacion = 'ENVIADO'/);
});

test("el worker recupera ENVIANDO atascados y pasa los filtros al reclamo", async () => {
  mensajes = [];
  const db = crearDb();
  const worker = new CorreoWorker({ baseDatos: db, servicio: crearServicio() });
  const resultado = await worker.procesarAhora({
    periodoId: CORREO.periodo_id,
    ids: [CORREO.id],
  });

  assert.equal(resultado.enviados, 1);
  assert.equal(db.llamadas[0].texto, SQL_RECUPERAR);
  const reclamo = db.llamadas.find((llamada) => llamada.texto === SQL_RECLAMAR);
  assert.equal(reclamo.params[1], CORREO.periodo_id);
  assert.deepEqual(reclamo.params[2], [CORREO.id]);
  assert.equal(db.marcados[0][1], "ENVIADO");
  assert.equal(db.marcados[0][4], null);
});

test("el PDF se genera al enviar y se adjunta al mensaje", async () => {
  mensajes = [];
  const db = crearDb();
  const original = reciboPdfService.generar;
  reciboPdfService.generar = async () => Buffer.from("%PDF-1.4");
  try {
    const worker = new CorreoWorker({ baseDatos: db, servicio: crearServicio() });
    await worker.procesarAhora();
    assert.equal(mensajes[0].adjuntos.length, 1);
    assert.equal(mensajes[0].adjuntos[0].filename, "recibo-periodo.pdf");
  } finally {
    reciboPdfService.generar = original;
  }
});

test("si el envío falla, queda PENDIENTE con backoff y error saneado", async () => {
  mensajes = [];
  const db = crearDb();
  const original = console.error;
  console.error = () => {};
  try {
    const worker = new CorreoWorker({
      baseDatos: db,
      servicio: crearServicio({ fallar: true }),
    });
    const resultado = await worker.procesarAhora();
    assert.equal(resultado.fallidos, 1);
    assert.equal(db.marcados[0][1], "PENDIENTE");
    assert.ok(db.marcados[0][3].includes("pass=[REDACTADO]"));
    assert.equal(db.marcados[0][3].includes("secreto123"), false);
    assert.ok(db.marcados[0][4] instanceof Date);
  } finally {
    console.error = original;
  }
});

test("sin PDF disponible se envía igual y se anota en ultimo_error", async () => {
  mensajes = [];
  const db = crearDb({ recibo: false });
  const worker = new CorreoWorker({ baseDatos: db, servicio: crearServicio() });
  await worker.procesarAhora();
  assert.equal(mensajes[0].adjuntos.length, 0);
  assert.match(db.marcados[0][3] ?? "", /No se encontró el recibo para el PDF/);
});

test("si no hay proveedor configurado no se reclama nada", async () => {
  mensajes = [];
  const db = crearDb();
  const servicio = crearServicio();
  servicio.config.configurado = false;
  servicio.config.motivo = "Falta CORREO_REMITENTE.";
  const original = console.warn;
  console.warn = () => {};
  try {
    const worker = new CorreoWorker({ baseDatos: db, servicio });
    const resultado = await worker.procesarAhora();
    assert.equal(resultado.enviados, 0);
    assert.equal(db.llamadas.some((llamada) => llamada.texto === SQL_RECLAMAR), false);
  } finally {
    console.warn = original;
  }
});
