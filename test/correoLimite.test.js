import { test } from "node:test";
import assert from "node:assert/strict";
import { CORREO_MAX, MENSAJE_CORREO_INVALIDO } from "../src/config/security.js";
import { validarCorreo } from "../src/services/NotificacionService.js";
import { User } from "../src/bo/Security/User.js";
import { Recovery } from "../src/bo/Session/Recovery.js";
import { ErrorNegocio } from "../src/errors/ErrorNegocio.js";

const dbQueRevienta = {
  query: async () => {
    throw new Error("no debería tocar la BD");
  },
  transaction: async () => {
    throw new Error("no debería tocar la BD");
  },
};

const CORREO_LARGO = `${"a".repeat(114)}@x.test`;

const esperar400 = async (promesa) => {
  await assert.rejects(
    promesa,
    (error) => {
      assert.ok(error instanceof ErrorNegocio);
      assert.equal(error.status, 400);
      assert.equal(error.message, MENSAJE_CORREO_INVALIDO);
      return true;
    },
  );
};

test("el límite de correo vive en un único lugar", () => {
  assert.equal(CORREO_MAX, 120);
  assert.equal(CORREO_LARGO.length, 121);
  assert.equal(validarCorreo("ana@ejemplo.test"), "ana@ejemplo.test");
  assert.equal(validarCorreo(null, { opcional: true }), null);
});

test("User.registrar rechaza el correo de 121 caracteres con el mensaje común", async () => {
  const usuario = new User(dbQueRevienta, {});
  await esperar400(
    usuario.registrar({
      cedula: "V-1",
      primer_nombre: "Ana",
      primer_apellido: "Pérez",
      username: "ana",
      password: "abcdefg1",
      perfiles: [1],
      email: CORREO_LARGO,
    }),
  );
});

test("Recovery.solicitar rechaza el correo de 121 caracteres con el mensaje común", async () => {
  const recovery = new Recovery(dbQueRevienta, { ip: "127.0.0.1" });
  await esperar400(recovery.solicitar(CORREO_LARGO));
});
