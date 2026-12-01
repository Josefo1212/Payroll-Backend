import { test } from "node:test";
import assert from "node:assert/strict";
import { Employee } from "../src/bo/Payroll/Employee.js";
import { queries } from "../src/bo/Payroll/loader.js";
import { queries as sessionQueries } from "../src/bo/Session/loader.js";
import { BusinessError } from "../src/errors/BusinessError.js";
import { crearReq } from "./helpers.js";

const PERSONA_ID = "22222222-2222-4222-8222-222222222222";
const CONTRATO_ID = "44444444-4444-4444-8444-444444444444";
const USUARIO_ID = "11111111-1111-4111-8111-111111111111";
const DESPIDO_ID = "77777777-7777-4777-8777-777777777777";

const MOTIVOS = [
  "RENUNCIA",
  "DESPIDO_JUSTIFICADO",
  "DESPIDO_INJUSTIFICADO",
  "FIN_DE_CONTRATO",
  "JUBILACION",
  "FALLECIMIENTO",
];

const PERSONA = {
  id: PERSONA_ID,
  cedula: "V-14567890",
  primer_nombre: "Luis",
  primer_apellido: "Gómez",
  email: "luis@ejemplo.test",
  estado: "ACTIVO",
};

const CONTRATO = {
  id: CONTRATO_ID,
  persona_id: PERSONA_ID,
  fecha_inicio: "2020-01-01",
  fecha_fin: null,
  estado: "VIGENTE",
};

function crearDb({
  persona = PERSONA,
  personaDetalle = PERSONA,
  contrato = CONTRATO,
  terminationExistente = null,
  user = { id: USUARIO_ID },
  personas = [],
  contratos = [],
  terminations = [],
  motivos = MOTIVOS,
  tokens = 2,
  sessiones = 1,
  fallarEmail = false,
  destinatarios = [],
} = {}) {
  const llamadas = [];
  const ejecutadas = [];
  const notificaciones = [];

  const responder = async (texto, params = []) => {
    llamadas.push({ texto, params });

    if (texto.startsWith("SAVEPOINT") || texto.startsWith("RELEASE") || texto.startsWith("ROLLBACK TO")) {
      return { rows: [] };
    }

    if (texto === queries.listarMotivosDespido) {
      return { rows: motivos.map((motivo) => ({ motivo })) };
    }
    if (texto === queries.findPersonaRegistro) {
      return { rows: personaDetalle ? [personaDetalle] : [] };
    }
    if (texto === queries.listarPersonasRegistro) {
      return { rows: personas };
    }
    if (texto === queries.findContratosDePersona) {
      return { rows: contratos };
    }
    if (texto === queries.findDespidosDePersona) {
      return { rows: terminations };
    }
    if (texto === queries.findPersonaForUpdate) {
      return { rows: persona ? [persona] : [] };
    }
    if (texto === queries.findContratoVigenteForUpdate) {
      return { rows: contrato ? [contrato] : [] };
    }
    if (texto === queries.findDespidoPorContrato) {
      return { rows: terminationExistente ? [terminationExistente] : [] };
    }
    if (texto === queries.insertDespido) {
      ejecutadas.push("insertDespido");
      return {
        rows: [
          {
            id: DESPIDO_ID,
            persona_id: params[0],
            contrato_id: params[1],
            motivo: params[2],
            fecha_termination: params[3],
            descripcion: params[4],
            registrado_por: params[5],
          },
        ],
      };
    }
    if (texto === queries.finalizarContrato) {
      ejecutadas.push("finalizarContrato");
      return {
        rows: [{ id: params[0], estado: "FINALIZADO", fecha_fin: params[1] }],
      };
    }
    if (texto === queries.inactivarPersona) {
      ejecutadas.push("inactivarPersona");
      return { rows: [{ id: params[0], estado: "INACTIVO" }] };
    }
    if (texto === queries.desactivarUsuarioDePersona) {
      ejecutadas.push("desactivarUsuario");
      return { rows: user ? [user] : [] };
    }
    if (texto === sessionQueries.revokeAllUserTokens) {
      ejecutadas.push("revocarTokens");
      return { rows: [], rowCount: tokens };
    }
    if (texto === sessionQueries.borrarSesionesDeUsuario) {
      ejecutadas.push("borrarSesiones");
      return { rows: [], rowCount: sessiones };
    }
    if (texto === sessionQueries.insertarNotificacionReferencia) {
      if (fallarEmail) {
        throw new Error("outbox no disponible");
      }
      const notificacion = {
        tipo: params[0],
        destinatario: params[1],
        asunto: params[2],
        cuerpo: params[3],
        referenciaId: params[4],
        referenciaTipo: params[7],
        personaId: params[9],
        creadoPor: params[10],
      };
      notificaciones.push(notificacion);
      ejecutadas.push("encolarEmail");
      return { rows: [{ id: "not-1" }] };
    }
    if (texto === queries.destinatariosAvisoColectivo) {
      return { rows: destinatarios };
    }
    if (texto === queries.actualizarEmailPersona) {
      ejecutadas.push("guardarEmail");
      return { rows: [{ id: params[0], email: params[1] }] };
    }
    if (texto === queries.listarDespidosRegistro) {
      return { rows: terminations };
    }

    throw new Error(`Consulta no simulada: ${texto}`);
  };

  const db = {
    llamadas,
    ejecutadas,
    notificaciones,
    query: responder,
    transaction: async (callback) => {
      llamadas.push({ texto: "BEGIN", params: [] });
      const resultado = await callback(db);
      llamadas.push({ texto: "COMMIT", params: [] });
      return resultado;
    },
  };

  return db;
}

const crearEmployee = (db) =>
  new Employee(db, crearReq({ userID: USUARIO_ID }));

test("despedir cierra contrato, persona, user, tokens y sessiones", async () => {
  const db = crearDb();
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
    "  Renuncia voluntaria  ",
  );

  assert.equal(resultado.termination.id, DESPIDO_ID);
  assert.equal(resultado.termination.descripcion, "Renuncia voluntaria");
  assert.equal(resultado.contrato.estado, "FINALIZADO");
  assert.equal(resultado.contrato.fecha_fin, "2026-11-18");
  assert.equal(resultado.userDesactivado, true);
  assert.equal(resultado.tokensRevocados, 2);
  assert.equal(resultado.sessionesCerradas, 1);
  assert.deepEqual(db.ejecutadas, [
    "insertDespido",
    "finalizarContrato",
    "inactivarPersona",
    "desactivarUsuario",
    "revocarTokens",
    "borrarSesiones",
    "encolarEmail",
  ]);

  const insert = db.llamadas.find((llamada) => llamada.texto === queries.insertDespido);
  assert.equal(insert.params[2], "RENUNCIA");
  assert.equal(insert.params[5], USUARIO_ID);
});

test("despedir encola un email formal con motivo, fecha y descripción", async () => {
  const db = crearDb();
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
    "Renuncia voluntaria",
  );

  assert.equal(resultado.emailEncolado, true);
  assert.equal(db.notificaciones.length, 1);
  const email = db.notificaciones[0];
  assert.equal(email.tipo, "DESPIDO");
  assert.equal(email.destinatario, "luis@ejemplo.test");
  assert.equal(email.referenciaId, DESPIDO_ID);
  assert.match(email.asunto, /Notificación de culminación laboral/);
  assert.match(email.cuerpo, /por motivo de Renuncia voluntaria/);
  assert.match(email.cuerpo, /18\/11\/2026/);
  assert.match(email.cuerpo, /Renuncia voluntaria/);
  assert.ok(!email.cuerpo.includes("ana@ejemplo.test"));
});

test("despedir avisa a todos los activos y a RRHH, sin repetir al despedido", async () => {
  const db = crearDb({
    destinatarios: [
      // El despedido ya quedó inactivo y recibió su email individual.
      {
        persona_id: PERSONA_ID,
        email: "luis@ejemplo.test",
        primer_nombre: "Luis",
        primer_apellido: "Gómez",
        es_gestor: false,
      },
      {
        persona_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        email: " Ana@Ejemplo.test ",
        primer_nombre: "Ana",
        primer_apellido: "Díaz",
        es_gestor: false,
      },
      // Misma persona con dos perfiles de gestión: un solo email.
      {
        persona_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
      {
        persona_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
      {
        persona_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        email: "email-no-valido",
        primer_nombre: "Pedro",
        primer_apellido: "Pérez",
        es_gestor: true,
      },
    ],
  });

  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "DESPIDO_JUSTIFICADO",
    "2026-11-18",
    "Entregar credenciales",
    { enviarAvisoColectivo: true },
  );

  assert.deepEqual(resultado.avisoColectivo, {
    destinatarios: 2,
    encolados: 2,
    omitidos: 0,
  });
  assert.equal(db.notificaciones.length, 3);
  assert.deepEqual(
    db.notificaciones.map((email) => email.destinatario),
    ["luis@ejemplo.test", "ana@ejemplo.test", "rrhh@ejemplo.test"],
  );
  const avisos = db.notificaciones.slice(1);
  assert.ok(
    avisos.every(
      (email) =>
        email.tipo === "DESPIDO" &&
        email.referenciaTipo === "DESPIDO_AVISO" &&
        email.referenciaId === DESPIDO_ID,
    ),
  );
  assert.match(avisos[0].cuerpo, /Estimado\/a Ana Díaz/);
  assert.match(avisos[0].cuerpo, /Luis Gómez/);
  assert.match(avisos[0].cuerpo, /Despido justificado/);
  assert.match(avisos[0].cuerpo, /Entregar credenciales/);
  assert.ok(!avisos[0].cuerpo.includes("ana@ejemplo.test"));
});

test("despedir no avisa al resto del personal por defecto", async () => {
  const db = crearDb({
    destinatarios: [
      {
        persona_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        email: "ana@ejemplo.test",
        primer_nombre: "Ana",
        primer_apellido: "Díaz",
        es_gestor: false,
      },
      {
        persona_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        email: "rrhh@ejemplo.test",
        primer_nombre: "Rosa",
        primer_apellido: "Vargas",
        es_gestor: true,
      },
    ],
  });
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
  );

  assert.deepEqual(resultado.avisoColectivo, {
    destinatarios: 0,
    encolados: 0,
    omitidos: 0,
  });
  assert.equal(db.notificaciones.length, 1);
  assert.deepEqual(
    db.notificaciones.map((email) => email.destinatario),
    ["luis@ejemplo.test"],
  );
});

test("despedir sin email completa el termination sin encolar email", async () => {
  const db = crearDb({ persona: { ...PERSONA, email: null } });
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "FIN_DE_CONTRATO",
    "2026-11-18",
  );

  assert.equal(resultado.emailEncolado, false);
  assert.equal(db.notificaciones.length, 0);
  assert.equal(resultado.contrato.estado, "FINALIZADO");
});

test("despedir con un email almacenado de más de 120 caracteres omite el aviso", async () => {
  const email = `${"a".repeat(114)}@x.test`;
  const db = crearDb({ persona: { ...PERSONA, email: email } });
  const original = console.warn;
  console.warn = () => {};
  try {
    const resultado = await crearEmployee(db).despedir(
      PERSONA_ID,
      "RENUNCIA",
      "2026-11-18",
    );
    assert.equal(resultado.emailEncolado, false);
    assert.equal(db.notificaciones.length, 0);
    assert.equal(resultado.termination.id, DESPIDO_ID);
  } finally {
    console.warn = original;
  }
});

test("un fallo al encolar no revierte el termination", async () => {
  const db = crearDb({ fallarEmail: true });
  const original = console.error;
  console.error = () => {};
  try {
    const resultado = await crearEmployee(db).despedir(
      PERSONA_ID,
      "RENUNCIA",
      "2026-11-18",
    );
    assert.equal(resultado.emailEncolado, false);
    assert.equal(resultado.termination.id, DESPIDO_ID);
    assert.ok(db.llamadas.some((llamada) => llamada.texto === "COMMIT"));
  } finally {
    console.error = original;
  }
});

test("despedir sin user asociado no falla y reporta cero sessiones", async () => {
  const db = crearDb({ user: null });
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "FIN_DE_CONTRATO",
    "2026-11-18",
  );

  assert.equal(resultado.userDesactivado, false);
  assert.equal(resultado.tokensRevocados, 0);
  assert.equal(resultado.sessionesCerradas, 0);
  assert.ok(!db.ejecutadas.includes("revocarTokens"));
});

test("despedir rechaza persona inexistente con 404", async () => {
  const db = crearDb({ persona: null });
  await assert.rejects(
    () => crearEmployee(db).despedir(PERSONA_ID, "RENUNCIA", "2026-11-18"),
    (error) =>
      error instanceof BusinessError && error.status === 404 && /no existe/.test(error.message),
  );
  assert.ok(!db.ejecutadas.includes("insertDespido"));
});

test("despedir rechaza persona ya inactiva y contrato inexistente con 409", async () => {
  await assert.rejects(
    () =>
      crearEmployee(crearDb({ persona: { ...PERSONA, estado: "INACTIVO" } })).despedir(
        PERSONA_ID,
        "RENUNCIA",
        "2026-11-18",
      ),
    (error) => error instanceof BusinessError && error.status === 409,
  );

  await assert.rejects(
    () => crearEmployee(crearDb({ contrato: null })).despedir(PERSONA_ID, "RENUNCIA", "2026-11-18"),
    (error) =>
      error instanceof BusinessError && error.status === 409 && /contrato vigente/.test(error.message),
  );
});

test("despedir rechaza un contrato ya despedido con 409", async () => {
  const db = crearDb({ terminationExistente: { id: DESPIDO_ID } });
  await assert.rejects(
    () => crearEmployee(db).despedir(PERSONA_ID, "RENUNCIA", "2026-11-18"),
    (error) =>
      error instanceof BusinessError && error.status === 409 && /ya tiene un termination/.test(error.message),
  );
});

test("despedir valida motivo, fecha real, fecha futura y fecha previa al contrato", async () => {
  const employee = crearEmployee(crearDb());

  await assert.rejects(
    () => employee.despedir(PERSONA_ID, "DESPIDO", "2026-11-18"),
    (error) => error instanceof BusinessError && error.status === 400 && /motivo/.test(error.message),
  );
  await assert.rejects(
    () => employee.despedir(PERSONA_ID, "RENUNCIA", "2026-02-30"),
    (error) => error instanceof BusinessError && error.status === 400 && /fecha real/.test(error.message),
  );
  await assert.rejects(
    () => employee.despedir(PERSONA_ID, "RENUNCIA", "2999-01-01"),
    (error) => error instanceof BusinessError && error.status === 400 && /futura/.test(error.message),
  );
  await assert.rejects(
    () => employee.despedir(PERSONA_ID, "RENUNCIA", "2019-12-31"),
    (error) =>
      error instanceof BusinessError && error.status === 400 && /anterior al inicio/.test(error.message),
  );
  await assert.rejects(
    () => employee.despedir("no-es-uuid", "RENUNCIA", "2026-11-18"),
    (error) => error instanceof BusinessError && error.status === 400 && /UUID/.test(error.message),
  );
});

test("despedir valida la descripción de más de 250 caracteres", async () => {
  await assert.rejects(
    () =>
      crearEmployee(crearDb()).despedir(
        PERSONA_ID,
        "RENUNCIA",
        "2026-11-18",
        "x".repeat(251),
      ),
    (error) =>
      error instanceof BusinessError && error.status === 400 && /250/.test(error.message),
  );
});

test("listar valida el estado y devuelve las filas", async () => {
  const filas = [{ id: PERSONA_ID, estado: "ACTIVO" }];
  const db = crearDb({ personas: filas });
  const employee = crearEmployee(db);

  assert.deepEqual(await employee.listar(), filas);
  assert.deepEqual(await employee.listar("ACTIVO"), filas);
  await assert.rejects(
    () => employee.listar("BAJA"),
    (error) => error instanceof BusinessError && error.status === 400,
  );
});

test("ver devuelve persona, contratos y terminations; 404 si no existe", async () => {
  const db = crearDb({ contratos: [CONTRATO], terminations: [{ id: DESPIDO_ID }] });
  const resultado = await crearEmployee(db).ver(PERSONA_ID);

  assert.equal(resultado.persona.id, PERSONA_ID);
  assert.equal(resultado.contratos.length, 1);
  assert.equal(resultado.terminations.length, 1);

  await assert.rejects(
    () => crearEmployee(crearDb({ personaDetalle: null })).ver(PERSONA_ID),
    (error) => error instanceof BusinessError && error.status === 404,
  );
});

test("listarMotivos devuelve los valores del enum en orden", async () => {
  const motivos = await crearEmployee(crearDb()).listarMotivos();
  assert.deepEqual(motivos, MOTIVOS);
});

test("listarDespidos devuelve el histórico", async () => {
  const filas = [{ id: DESPIDO_ID, motivo: "RENUNCIA" }];
  const db = crearDb({ terminations: filas });
  assert.deepEqual(await crearEmployee(db).listarDespidos(), filas);
});

test("el resultado del termination informa el estado del email y su referencia", async () => {
  const db = crearDb();
  const sinEmail = await crearEmployee(db).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
  );
  assert.equal(sinEmail.email.estado, "ENCOLADO");
  assert.equal(sinEmail.email.terminationId, DESPIDO_ID);
  assert.equal(sinEmail.email.destinatario, "luis@ejemplo.test");

  const sinEnvio = await crearEmployee(crearDb()).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
    null,
    { enviarEmail: false },
  );
  assert.equal(sinEnvio.email.estado, "NO_SOLICITADO");
  assert.deepEqual(sinEnvio.avisoColectivo, {
    destinatarios: 0,
    encolados: 0,
    omitidos: 0,
  });

  const omitido = await crearEmployee(crearDb({ persona: { ...PERSONA, email: null } })).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
  );
  assert.equal(omitido.email.estado, "OMITIDO_SIN_CORREO");
});

test("emailDestino se guarda en la misma transacción del termination", async () => {
  const db = crearDb({ persona: { ...PERSONA, email: null } });
  const resultado = await crearEmployee(db).despedir(
    PERSONA_ID,
    "RENUNCIA",
    "2026-11-18",
    null,
    { emailDestino: "nuevo@ejemplo.test" },
  );

  assert.deepEqual(db.ejecutadas.slice(0, 2), ["guardarEmail", "insertDespido"]);
  assert.equal(db.notificaciones[0].destinatario, "nuevo@ejemplo.test");
  assert.equal(resultado.email.estado, "ENCOLADO");
  assert.equal(resultado.email.destinatario, "nuevo@ejemplo.test");
});

test("si falla el termination se revierte el email guardado", async () => {
  const db = crearDb({ persona: { ...PERSONA, email: null } });
  const responderOriginal = db.query;
  const llamadas = [];
  db.query = async (texto, params) => {
    llamadas.push(texto);
    if (texto === queries.insertDespido) {
      throw new Error("falló el termination");
    }
    return responderOriginal(texto, params);
  };
  await assert.rejects(
    () => crearEmployee(db).despedir(PERSONA_ID, "RENUNCIA", "2026-11-18", null, {
      emailDestino: "nuevo@ejemplo.test",
    }),
  );
  assert.ok(llamadas.includes(queries.actualizarEmailPersona));
  assert.equal(db.notificaciones.length, 0);
});
