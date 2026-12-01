import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REINTENTOS_MAX,
  INTERVALO_BUCLE_MS,
  leerOpciones,
  validarOpciones,
  configuracionSmtp,
  mensajeHttp,
  mensajeSmtp,
  debeReintentar,
  retardo,
} from "../src/services/EmailDeliveryService.js";

const CORREO = {
  destinatario: "luis@ejemplo.test",
  asunto: "Recibo de pago — Noviembre 2026",
  cuerpo: "Neto a pagar: 1465.11\n\nGracias",
  adjunto_nombre: "recibo-V-12345678-2026-11-16.pdf",
  adjunto: Buffer.from("%PDF-1.4"),
};

test("leerOpciones reconoce proveedor, límite y bucle", () => {
  assert.deepEqual(
    leerOpciones(["--proveedor", "smtp", "--limite", "5", "--bucle"]),
    { simular: false, proveedor: "smtp", limite: 5, bucle: true },
  );
  assert.equal(leerOpciones([]).proveedor, "desactivado");
  assert.equal(INTERVALO_BUCLE_MS, 10_000);
});

test("validarOpciones rechaza proveedores y límites fuera de rango", () => {
  assert.doesNotThrow(() => validarOpciones({ proveedor: "smtp", limite: 20 }));
  assert.throws(
    () => validarOpciones({ proveedor: "ftp", limite: 20 }),
    /proveedor/,
  );
  assert.throws(
    () => validarOpciones({ proveedor: "http", limite: 101 }),
    /limite/,
  );
});

test("el mensaje http lleva el adjunto en base64 y una versión HTML", () => {
  const mensaje = mensajeHttp(CORREO, "nomina@example.test");

  assert.equal(mensaje.from, "nomina@example.test");
  assert.equal(mensaje.to, CORREO.destinatario);
  assert.equal(mensaje.subject, CORREO.asunto);
  assert.equal(mensaje.text, CORREO.cuerpo);
  assert.match(mensaje.html, /<h2>Recibo de pago/);
  assert.equal(mensaje.attachments[0].filename, CORREO.adjunto_nombre);
  assert.equal(mensaje.attachments[0].encoding, "base64");
  assert.equal(
    Buffer.from(mensaje.attachments[0].content, "base64").toString("latin1"),
    "%PDF-1.4",
  );
});

test("el mensaje smtp lleva el adjunto como Buffer", () => {
  const mensaje = mensajeSmtp(CORREO, "nomina@example.test");
  assert.ok(Buffer.isBuffer(mensaje.attachments[0].content));
  assert.equal(mensaje.attachments[0].content.toString("latin1"), "%PDF-1.4");
});

test("configuracionSmtp lee host, puerto, credenciales y remitente", () => {
  const configuracion = configuracionSmtp({
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "465",
    SMTP_USER: "usuario",
    SMTP_PASS: "clave",
    CORREO_REMITENTE: "nomina@example.test",
  });

  assert.equal(configuracion.transport.host, "smtp.example.test");
  assert.equal(configuracion.transport.port, 465);
  assert.equal(configuracion.transport.secure, true);
  assert.deepEqual(configuracion.transport.auth, {
    user: "usuario",
    pass: "clave",
  });
  assert.equal(configuracion.remitente, "nomina@example.test");

  assert.throws(() => configuracionSmtp({ SMTP_PORT: "587" }), /SMTP_HOST/);
  assert.equal(
    configuracionSmtp({ SMTP_HOST: "smtp", CORREO_REMITENTE: "r@test" })
      .transport.secure,
    false,
  );
});

test("los reintentos tienen tope y backoff de 30 s × 2^(intentos-1)", () => {
  assert.equal(REINTENTOS_MAX, 5);
  assert.equal(debeReintentar("FALLIDO", 4), true);
  assert.equal(debeReintentar("FALLIDO", 5), false);
  assert.equal(debeReintentar("PENDIENTE", 0), false);
  assert.equal(retardo(1), 30_000);
  assert.equal(retardo(2), 60_000);
  assert.equal(retardo(4), 240_000);
});
