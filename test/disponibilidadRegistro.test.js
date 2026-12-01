import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/bo/Security/User.js";
import { Security } from "../src/security/Security.js";
import { BusinessError } from "../src/errors/BusinessError.js";
import { crearDbFalso, crearReq, queries } from "./helpers.js";

const dbConDisponibilidad = ({
  cedula = false,
  email = false,
  username = false,
} = {}) => {
  const llamadas = [];
  const db = {
    llamadas,
    query: async (texto, params = []) => {
      llamadas.push({ texto, params });
      if (texto === queries.existePersona) {
        return { rows: [{ cedula, email }] };
      }
      if (texto === queries.existeUsuario) {
        return { rows: [{ username }] };
      }
      throw new Error(`Consulta no simulada: ${texto}`);
    },
    transaction: async (fn) => fn(db),
  };
  return db;
};

const crearUsuario = (db, req = {}) => new User(db, req);

test("verificarDisponibilidad está en el prototipo para la reflexión", () => {
  assert.equal(
    Object.prototype.hasOwnProperty.call(User.prototype, "verificarDisponibilidad"),
    true,
  );
  assert.equal(typeof User.prototype.verificarDisponibilidad, "function");
});

test("verificarDisponibilidad devuelve los tres campos libres", async () => {
  const db = dbConDisponibilidad();
  const resultado = await crearUsuario(db).verificarDisponibilidad({
    username: "ana.perez",
    cedula: "V-12345678",
    email: "ana@ejemplo.test",
  });

  assert.equal(resultado.disponible, true);
  assert.deepEqual(resultado.conflictos, []);
  assert.equal(resultado.campos.username.valor, "ana.perez");
  assert.equal(resultado.campos.email.valor, "ana@ejemplo.test");
  assert.equal(db.llamadas.length, 2);
});

test("verificarDisponibilidad informa cada campo ocupado", async () => {
  const db = dbConDisponibilidad({
    cedula: true,
    email: true,
    username: true,
  });
  const resultado = await crearUsuario(db).verificarDisponibilidad({
    username: "ana",
    cedula: "V-1",
    email: "ana@ejemplo.test",
  });

  assert.equal(resultado.disponible, false);
  assert.deepEqual(resultado.conflictos, ["username", "cedula", "email"]);
  assert.match(resultado.campos.cedula.mensaje, /Ya existe/);
  assert.equal(resultado.campos.cedula.disponible, false);
});

test("verificarDisponibilidad normaliza username y email como el alta", async () => {
  const db = dbConDisponibilidad();
  const resultado = await crearUsuario(db).verificarDisponibilidad({
    username: "Ana.Perez",
    email: "ANA@EJEMPLO.TEST",
  });
  assert.equal(resultado.campos.username.valor, "ana.perez");
  assert.equal(resultado.campos.email.valor, "ana@ejemplo.test");
  assert.equal(db.llamadas[1].params[0], "ana.perez");
});

test("los mensajes de ocupado nombran el campo", async () => {
  const db = dbConDisponibilidad({ cedula: true, email: true, username: true });
  const resultado = await crearUsuario(db).verificarDisponibilidad({
    username: "ana",
    cedula: "V-1",
    email: "ana@ejemplo.test",
  });
  assert.equal(
    resultado.campos.cedula.mensaje,
    "Ya existe una persona con esa cédula.",
  );
  assert.equal(
    resultado.campos.email.mensaje,
    "Ya existe una persona con ese email.",
  );
  assert.equal(
    resultado.campos.username.mensaje,
    "Ya existe un usuario con ese nombre de usuario.",
  );
});

test("verificarDisponibilidad limita las consultas por usuario o IP", async () => {
  const db = dbConDisponibilidad();
  const req = { ip: "limite-disponibilidad-test" };
  for (let indice = 0; indice < 40; indice += 1) {
    await crearUsuario(db, req).verificarDisponibilidad({ username: "ana" });
  }
  await assert.rejects(
    () => crearUsuario(db, req).verificarDisponibilidad({ username: "ana" }),
    (error) => error instanceof BusinessError && error.status === 429,
  );
});

test("verificarDisponibilidad valida el formato antes de consultar", async () => {
  const db = dbConDisponibilidad();
  await assert.rejects(
    () => crearUsuario(db).verificarDisponibilidad({ username: "ana con espacio" }),
    (error) => error instanceof BusinessError && error.status === 400,
  );
  await assert.rejects(
    () => crearUsuario(db).verificarDisponibilidad({}),
    (error) => error instanceof BusinessError && error.status === 400,
  );
  assert.equal(db.llamadas.length, 0);
});

test("el visitante puede ejecutar verificarDisponibilidad por /execute", async () => {
  const db = dbConDisponibilidad({ username: true });
  const seguridad = new Security(db);
  const respuesta = await seguridad.executeMethod(
    {
      subsystem: "Security",
      class: "User",
      method: "verificarDisponibilidad",
      params: [{ username: "ana" }],
    },
    {},
  );

  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.body.disponible, false);
  assert.deepEqual(respuesta.body.conflictos, ["username"]);
});

test("registrar devuelve detalles estructurados en el 409", async () => {
  const db = dbConDisponibilidad({ cedula: true, email: true, username: true });
  await assert.rejects(
    () =>
      crearUsuario(db, crearReq()).registrar({
        cedula: "V-1",
        primer_nombre: "Ana",
        primer_apellido: "Pérez",
        username: "ana",
        email: "ana@ejemplo.test",
        perfiles: [1],
        password: "abcdefg1",
      }),
    (error) => {
      assert.ok(error instanceof BusinessError);
      assert.equal(error.status, 409);
      assert.deepEqual(error.detalles.conflictos, ["username", "cedula", "email"]);
      assert.equal(error.detalles.disponible, false);
      assert.equal(error.detalles.campos.username.disponible, false);
      return true;
    },
  );
});

test("registrar no rompe el contrato cuando no hay duplicados", async () => {
  const db = crearDbFalso();
  const usuario = crearUsuario(db, crearReq());
  const resultado = await usuario.registrar({
    cedula: "V-1",
    primer_nombre: "Ana",
    primer_apellido: "Pérez",
    username: "ana",
    perfiles: [1],
    password: "abcdefg1",
  });
  assert.equal(resultado.username, "ana");
});
