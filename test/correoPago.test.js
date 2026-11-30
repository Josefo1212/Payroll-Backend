import { test } from "node:test";
import assert from "node:assert/strict";
import { Period } from "../src/bo/Payroll/Period.js";
import { queries } from "../src/bo/Payroll/loader.js";
import { queries as sessionQueries } from "../src/bo/Session/loader.js";
import { notificacionService, cuerpoHtml } from "../src/services/NotificacionService.js";
import { crearReq } from "./helpers.js";

const PERIODO_ID = "33333333-3333-4333-8333-333333333333";
const USUARIO_ID = "11111111-1111-4111-8111-111111111111";
const RECIBO_1 = "55555555-5555-4555-8555-555555555555";
const RECIBO_2 = "66666666-6666-4666-8666-666666666666";
const RECIBO_3 = "77777777-7777-4777-8777-777777777777";

const PERIODO = {
  id: PERIODO_ID,
  fecha_inicio: "2026-11-16",
  fecha_fin: "2026-11-30",
  frecuencia: "QUINCENAL",
  estado: "PROCESADO",
  descripcion: "Quincena 2 de noviembre 2026",
};

const RECIBOS = [
  {
    id: RECIBO_1,
    persona_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    cedula: "V-12345678",
    primer_nombre: "Luis",
    primer_apellido: "Gómez",
    email: "luis@ejemplo.test",
    monto_total: "1465.11",
    estado: "PAGADO",
    fecha_pago: "2026-12-01",
    fecha_inicio: "2026-11-16",
    fecha_fin: "2026-11-30",
    metodo_pago: "TRANSFERENCIA",
  },
  {
    id: RECIBO_2,
    persona_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    cedula: "V-87654321",
    primer_nombre: "Ana",
    primer_apellido: "Díaz",
    email: "ana@ejemplo.test",
    monto_total: "980.00",
    estado: "PAGADO",
    fecha_pago: "2026-12-01",
    fecha_inicio: "2026-11-16",
    fecha_fin: "2026-11-30",
    metodo_pago: "PAGO_MOVIL",
  },
  {
    id: RECIBO_3,
    persona_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    cedula: "V-11223344",
    primer_nombre: "Pedro",
    primer_apellido: "Pérez",
    email: null,
    monto_total: "750.00",
    estado: "PAGADO",
    fecha_pago: "2026-12-01",
    fecha_inicio: "2026-11-16",
    fecha_fin: "2026-11-30",
    metodo_pago: "EFECTIVO",
  },
];

const DETALLE = [
  { tipo_concepto: "ASIGNACION", nombre_concepto: "Sueldo", monto: "980.00" },
];

function crearDb({
  fallarPara = null,
  fallarInsercion = false,
  destinatarios = [],
} = {}) {
  const llamadas = [];
  const notificaciones = [];
  const cliente = {
    query: async (texto, params = []) => {
      llamadas.push({ texto, params });
      if (texto === "BEGIN" || texto === "COMMIT" || texto === "ROLLBACK") {
        return { rows: [] };
      }
      if (texto.startsWith("SAVEPOINT") || texto.startsWith("RELEASE")) {
        return { rows: [] };
      }
      if (texto.startsWith("ROLLBACK TO")) {
        return { rows: [] };
      }
      if (texto === queries.findPeriodoById) {
        return { rows: [{ ...PERIODO }] };
      }
      if (texto === queries.pagarRecibosPeriodo) {
        return { rows: RECIBOS.map((recibo) => ({ id: recibo.id })) };
      }
      if (texto === queries.updatePeriodoEstado) {
        return { rows: [{ ...PERIODO, estado: "PAGADO" }] };
      }
      if (texto === queries.findRecibosParaCorreoPorPeriodo) {
        return { rows: RECIBOS };
      }
      if (texto === queries.destinatariosAvisoColectivo) {
        return { rows: destinatarios };
      }
      if (texto === queries.findDetallePorRecibo) {
        return { rows: DETALLE };
      }
      if (texto === sessionQueries.insertarNotificacionReferencia) {
        const [
          tipo, destinatario, asunto, cuerpo, referenciaId, adjuntoNombre,
          adjunto, referenciaTipo, periodoId, personaId, creadoPor,
        ] = params;
        if (fallarInsercion || destinatario === fallarPara) {
          throw new Error("outbox no disponible");
        }
        const duplicado = notificaciones.some(
          (notificacion) =>
            notificacion.tipo === tipo &&
            notificacion.referenciaId === referenciaId &&
            notificacion.destinatario === destinatario,
        );
        if (duplicado) {
          return { rows: [] };
        }
        const notificacion = {
          tipo,
          destinatario,
          asunto,
          cuerpo,
          referenciaId,
          adjuntoNombre,
          adjunto,
          referenciaTipo,
          periodoId,
          personaId,
          creadoPor,
        };
        notificaciones.push(notificacion);
        return { rows: [{ id: `not-${notificaciones.length}` }] };
      }
      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };
  return {
    llamadas,
    notificaciones,
    query: cliente.query,
    transaction: async (fn) => {
      await cliente.query("BEGIN");
      const resultado = await fn(cliente);
      await cliente.query("COMMIT");
      return resultado;
    },
  };
}

const crearPeriodo = (db) =>
  new Period(db, crearReq({ userID: USUARIO_ID }));

test("pagar encola un correo con referencias y omite los que no tienen email", async () => {
  const db = crearDb();
  const resultado = await crearPeriodo(db).pagar(
    PERIODO_ID,
    "2026-12-01",
    "TRANSFERENCIA",
  );

  assert.equal(resultado.recibosPagados, 3);
  assert.equal(resultado.encolados, 2);
  assert.equal(resultado.omitidos, 1);
  assert.equal(db.notificaciones.length, 2);
  assert.deepEqual(
    db.notificaciones.map((correo) => correo.destinatario),
    ["luis@ejemplo.test", "ana@ejemplo.test"],
  );

  const primero = db.notificaciones[0];
  assert.equal(primero.tipo, "RECIBO_PAGO");
  assert.equal(primero.asunto, "Recibo de pago — Quincena 2 de noviembre 2026");
  assert.ok(primero.asunto.length <= 200);
  assert.equal(primero.referenciaId, RECIBO_1);
  assert.match(primero.cuerpo, /Luis Gómez/);
  assert.match(primero.cuerpo, /Quincena 2 de noviembre 2026/);
  assert.match(primero.cuerpo, /2026-12-01/);
  assert.match(primero.cuerpo, /1,465\.11|1465\.11/);
  assert.match(primero.cuerpo, /Transferencia/);
  // El PDF se genera al enviar: la outbox guarda solo la referencia al recibo.
  assert.equal(primero.adjuntoNombre, null);
  assert.equal(primero.adjunto, null);
  assert.equal(primero.referenciaTipo, "RECIBO");
  assert.equal(primero.periodoId, PERIODO_ID);
  assert.equal(primero.personaId, RECIBOS[0].persona_id);
  assert.equal(primero.creadoPor, USUARIO_ID);
  assert.match(db.notificaciones[1].cuerpo, /Transferencia/);
  assert.ok(db.llamadas.some((llamada) => llamada.texto === "COMMIT"));
});

test("pagar avisa a todos los empleados activos y a RRHH sin montos", async () => {
  const db = crearDb({
    destinatarios: [
      {
        persona_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        email: "luis@ejemplo.test",
        primer_nombre: "Luis",
        primer_apellido: "Gómez",
        es_gestor: false,
      },
      {
        persona_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        email: " NoTieneRecibo@Ejemplo.test ",
        primer_nombre: "Elena",
        primer_apellido: "Ruiz",
        es_gestor: false,
      },
      {
        persona_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
      {
        persona_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
      {
        persona_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        email: "no-valido",
        primer_nombre: "Pedro",
        primer_apellido: "Pérez",
        es_gestor: true,
      },
    ],
  });

  const resultado = await crearPeriodo(db).pagar(
    PERIODO_ID,
    "2026-12-01",
    "TRANSFERENCIA",
    null,
    null,
    { enviarAvisoColectivo: true },
  );

  assert.deepEqual(resultado.avisoColectivo, {
    destinatarios: 3,
    encolados: 3,
    omitidos: 0,
  });
  // Dos recibos individuales + tres avisos colectivos.
  assert.equal(db.notificaciones.length, 5);
  const avisos = db.notificaciones.slice(2);
  assert.deepEqual(
    avisos.map((correo) => correo.destinatario),
    ["luis@ejemplo.test", "notienerecibo@ejemplo.test", "rrhh@ejemplo.test"],
  );
  assert.ok(
    avisos.every(
      (correo) =>
        correo.tipo === "RECIBO_PAGO" &&
        correo.referenciaTipo === "PERIODO" &&
        correo.referenciaId === PERIODO_ID &&
        correo.periodoId === PERIODO_ID,
    ),
  );
  assert.match(avisos[0].cuerpo, /Estimado\/a Luis Gómez/);
  assert.match(avisos[0].cuerpo, /Quincena 2 de noviembre 2026/);
  assert.match(avisos[0].cuerpo, /2026-12-01/);
  assert.ok(!avisos[0].cuerpo.includes("1,465.11"));
  assert.ok(!avisos[0].cuerpo.includes("980.00"));
});

test("pagar no avisa a todos los empleados por defecto", async () => {
  const db = crearDb({
    destinatarios: [
      {
        persona_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        email: "luis@ejemplo.test",
        primer_nombre: "Luis",
        primer_apellido: "Gómez",
        es_gestor: false,
      },
      {
        persona_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
    ],
  });
  const resultado = await crearPeriodo(db).pagar(
    PERIODO_ID,
    "2026-12-01",
    "TRANSFERENCIA",
  );

  assert.deepEqual(resultado.avisoColectivo, {
    destinatarios: 0,
    encolados: 0,
    omitidos: 0,
  });
  assert.equal(db.notificaciones.length, 2);
  assert.deepEqual(
    db.notificaciones.map((correo) => correo.destinatario),
    ["luis@ejemplo.test", "ana@ejemplo.test"],
  );
  assert.ok(
    db.notificaciones.every((correo) => correo.referenciaTipo === "RECIBO"),
  );
});

test("pagar con enviarCorreos=false no encola y devuelve sinCorreo", async () => {
  const db = crearDb();
  const resultado = await crearPeriodo(db).pagar(
    PERIODO_ID,
    "2026-12-01",
    "TRANSFERENCIA",
    null,
    null,
    { enviarCorreos: false },
  );

  assert.equal(resultado.recibosPagados, 3);
  assert.equal(resultado.encolados, 0);
  assert.equal(db.notificaciones.length, 0);
  assert.deepEqual(resultado.avisoColectivo, {
    destinatarios: 0,
    encolados: 0,
    omitidos: 0,
  });
  assert.deepEqual(
    resultado.sinCorreo.map((persona) => persona.cedula),
    ["V-11223344"],
  );
});

test("pagar devuelve sinCorreo con nombre y cédula", async () => {
  const db = crearDb();
  const resultado = await crearPeriodo(db).pagar(PERIODO_ID, "2026-12-01", "TRANSFERENCIA");
  assert.deepEqual(resultado.sinCorreo, [
    {
      personaId: RECIBOS[2].persona_id,
      nombre: "Pedro Pérez",
      cedula: "V-11223344",
    },
  ]);
});

test("un fallo al encolar no revierte el pago", async () => {
  const db = crearDb({ fallarPara: "ana@ejemplo.test" });
  const original = console.error;
  console.error = () => {};
  try {
    const resultado = await crearPeriodo(db).pagar(
      PERIODO_ID,
      "2026-12-01",
      "TRANSFERENCIA",
    );
    assert.equal(resultado.encolados, 1);
    assert.equal(resultado.omitidos, 2);
    assert.equal(db.notificaciones.length, 1);
    assert.ok(db.llamadas.some((llamada) => llamada.texto === "COMMIT"));
  } finally {
    console.error = original;
  }
});

test("el cuerpo HTML conserva el contenido y escapa caracteres", () => {
  const html = cuerpoHtml("Neto <b>100.00</b>\n\nGracias", "Recibo de pago");
  assert.match(html, /<h2>Recibo de pago<\/h2>/);
  assert.match(html, /&lt;b&gt;100\.00&lt;\/b&gt;/);
  assert.match(html, /<p>Gracias<\/p>/);
});

test("un reintento con la misma referencia no duplica el correo", async () => {
  const db = crearDb();
  const datos = {
    tipo: "RECIBO_PAGO",
    destinatario: "luis@ejemplo.test",
    asunto: "Recibo de pago — prueba",
    cuerpo: "Cuerpo",
    referenciaId: RECIBO_1,
  };

  assert.equal(await notificacionService.encolar(db, datos), true);
  assert.equal(await notificacionService.encolar(db, datos), false);
  assert.equal(db.notificaciones.length, 1);
  assert.match(
    sessionQueries.insertarNotificacionReferencia,
    /ON CONFLICT DO NOTHING/,
  );
});
