import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PlantillaCorreoService,
  escaparHtml,
  formatearMonto,
  metodoPagoLegible,
  motivoLegible,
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

test("los correos traducen códigos y fechas para quien los lee", () => {
  const servicio = new PlantillaCorreoService();
  assert.equal(motivoLegible("DESPIDO_JUSTIFICADO"), "Despido justificado");
  assert.equal(metodoPagoLegible("PAGO_MOVIL"), "Pago móvil");
  assert.equal(formatearMonto("1465.11"), "1.465,11");

  const mensaje = servicio.construir("DESPIDO", {
    nombre: "Ana Díaz",
    motivo: "RENUNCIA",
    fecha: "2026-11-18",
  });
  assert.match(mensaje.asunto, /culminación laboral/);
  assert.match(mensaje.texto, /18\/11\/2026/);
  assert.match(mensaje.texto, /Renuncia voluntaria/);
  assert.doesNotMatch(mensaje.texto, /RENUNCIA|2026-11-18/);
});

test("los avisos colectivos se pueden construir pero no se ofrecen como plantilla", () => {
  const servicio = new PlantillaCorreoService();
  assert.ok(!servicio.listar().some((plantilla) => plantilla.clave.startsWith("AVISO")));
  assert.match(
    servicio.construir("AVISO_PAGO", { periodo: "Enero 2027", fechaPago: "2027-01-31" }).asunto,
    /nómina pagada/,
  );
  const aviso = servicio.construir("AVISO_DESPIDO", {
    nombre: "Ana",
    empleado: "Luis",
    motivo: "RENUNCIA",
  });
  assert.match(aviso.texto, /Estimado\/a Ana/);
  assert.match(aviso.texto, /Luis/);
  assert.match(aviso.texto, /Renuncia voluntaria/);
  assert.doesNotMatch(aviso.texto, /Ana culminó/);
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
