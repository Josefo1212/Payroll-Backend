import { test } from "node:test";
import assert from "node:assert/strict";
import { CorreoService, sanearError } from "../src/services/CorreoService.js";

const base = {
  CORREO_REMITENTE: "nomina@example.test",
  CORREO_PROVEEDOR: "desactivado",
};

test("estado() informa del proveedor y del motivo sin exponer secretos", () => {
  const servicio = new CorreoService({ entorno: { ...base } });
  const estado = servicio.estado();

  assert.equal(estado.proveedor, "desactivado");
  assert.equal(estado.configurado, false);
  assert.match(estado.motivo, /desactivado/);
  assert.equal(estado.remitente, "nomina@example.test");
  assert.equal(estado.workerActivo, false);
  assert.equal(JSON.stringify(estado).includes("SUPER_SECRETO"), false);

  servicio.marcarWorker(true);
  assert.equal(servicio.estado().workerActivo, true);
});

test("smtp sin host no está configurado y explica qué falta", () => {
  const servicio = new CorreoService({
    entorno: { ...base, CORREO_PROVEEDOR: "smtp" },
  });
  assert.equal(servicio.estado().configurado, false);
  assert.match(servicio.estado().motivo, /SMTP_HOST/);
});

test("consola está prohibida en producción", () => {
  assert.throws(
    () =>
      new CorreoService({
        entorno: { ...base, CORREO_PROVEEDOR: "consola", NODE_ENV: "production" },
      }),
    /prohibido en producción/,
  );
});

test("el proveedor consola entrega y devuelve su nombre", async () => {
  const servicio = new CorreoService({
    entorno: { ...base, CORREO_PROVEEDOR: "consola" },
  });
  const lineas = [];
  const original = console.info;
  console.info = (...partes) => lineas.push(partes);
  try {
    const resultado = await servicio.enviar({
      destinatario: "ana@ejemplo.test",
      asunto: "Prueba",
      texto: "Hola Ana",
    });
    assert.equal(resultado.proveedor, "consola");
    assert.equal(lineas.length, 1);
    assert.equal(lineas[0][1].para, "ana@ejemplo.test");
  } finally {
    console.info = original;
  }
});

test("sanearError quita credenciales y recorta el mensaje", () => {
  const mensaje = sanearError(
    new Error("CONNECT failed pass=supersecreto https://user:clave@smtp.test/x " + "a".repeat(400)),
  );
  assert.equal(mensaje.includes("supersecreto"), false);
  assert.equal(mensaje.includes("clave@smtp.test"), false);
  assert.ok(mensaje.length <= 300);
});
