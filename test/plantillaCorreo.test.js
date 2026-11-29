import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PlantillaCorreoService,
  escaparHtml,
} from "../src/services/PlantillaCorreoService.js";

test("las plantillas están disponibles para la vista previa", () => {
  const plantillas = new PlantillaCorreoService().listar();
  assert.deepEqual(
    plantillas.map((plantilla) => plantilla.clave),
    ["RECIBO_PAGO", "DESPIDO", "RECUPERACION"],
  );
  assert.ok(plantillas.every((plantilla) => plantilla.campos.length > 0));
});

test("la plantilla de recibo escapa el nombre y el período", () => {
  const mensaje = new PlantillaCorreoService().construir("RECIBO_PAGO", {
    nombre: '<script>alert("x")</script>',
    periodo: "Enero <b>2027</b>",
    fechaPago: "2027-01-31",
    monto: "100.00",
    metodoPago: "Transferencia",
  });

  assert.equal(mensaje.asunto.includes("<b>"), false);
  assert.match(mensaje.html, /&lt;script&gt;/);
  assert.match(mensaje.html, /&lt;b&gt;2027&lt;\/b&gt;/);
  assert.equal(mensaje.html.includes("<script>"), false);
});

test("la plantilla de despido omite la nota vacía y usa el contacto configurado", () => {
  const mensaje = new PlantillaCorreoService().construir("DESPIDO", {
    nombre: "Ana Díaz",
    motivo: "Renuncia",
    fecha: "2026-11-30",
    nota: "",
    contacto: "rrhh@tudominio.com",
  });
  assert.match(mensaje.texto, /rrhh@tudominio.com/);
  assert.equal(mensaje.texto.includes("Observaciones"), false);
});

test("la vista previa rechaza una plantilla inexistente", () => {
  assert.throws(
    () => new PlantillaCorreoService().vistaPrevia("NO_EXISTE"),
    /Plantilla desconocida/,
  );
  assert.equal(escaparHtml("&<>\"'"), "&amp;&lt;&gt;&quot;&#39;");
});
