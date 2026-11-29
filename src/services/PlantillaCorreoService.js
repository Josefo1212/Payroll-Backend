import { cuerpoHtml } from "./NotificacionService.js";

// Los valores del negocio (nombre, motivo, nota, período) llegan de la BD y
// pueden contener HTML. Se escapan antes de interpolarlos en el texto y en el
// HTML; el texto ya es seguro y `cuerpoHtml` vuelve a escapar por capas.
export const escaparHtml = (valor) =>
  String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const PLANTILLAS = [
  {
    clave: "RECIBO_PAGO",
    nombre: "Recibo de pago",
    descripcion: "Aviso de pago con el detalle del período y el recibo adjunto.",
    campos: ["nombre", "periodo", "fechaPago", "monto", "metodoPago"],
  },
  {
    clave: "DESPIDO",
    nombre: "Notificación de despido",
    descripcion: "Comunicación de baja laboral con motivo, fecha y contacto de RRHH.",
    campos: ["nombre", "motivo", "fecha", "nota", "contacto"],
  },
  {
    clave: "RECUPERACION",
    nombre: "Recuperación de contraseña",
    descripcion: "Enlace de un solo uso para restablecer la contraseña.",
    campos: ["nombre", "enlace", "minutos"],
  },
];

const limite = (valor, maximo) => String(valor ?? "").trim().slice(0, maximo);

const CUERPOS = {
  RECIBO_PAGO: (datos) => ({
    asunto: `Recibo de pago — ${escaparHtml(limite(datos.periodo, 170))}`.slice(0, 200),
    texto: [
      `Estimado/a ${limite(datos.nombre, 120)}:`,
      "",
      `Adjunto el recibo de pago correspondiente al período ${limite(datos.periodo, 170)}.`,
      `Fecha de pago: ${limite(datos.fechaPago, 40)}`,
      `Neto a pagar: ${limite(datos.monto, 40)}`,
      `Método de pago: ${limite(datos.metodoPago, 60)}`,
      "",
      "Atentamente,",
      "Sistema de Nómina",
    ].join("\n"),
  }),
  DESPIDO: (datos) => ({
    asunto: `Notificación de despido — ${escaparHtml(limite(datos.nombre, 150))}`.slice(0, 200),
    texto: [
      `Estimado/a ${limite(datos.nombre, 120)}:`,
      "",
      "Se le notifica que su relación laboral ha finalizado.",
      `Motivo: ${limite(datos.motivo, 120)}`,
      `Fecha de despido: ${limite(datos.fecha, 40)}`,
      datos.nota ? `Observaciones: ${limite(datos.nota, 500)}` : null,
      "",
      "Atentamente,",
      limite(datos.contacto, 120) || "Departamento de Recursos Humanos",
    ]
      .filter((linea) => linea !== null)
      .join("\n"),
  }),
  RECUPERACION: (datos) => ({
    asunto: "Restablece tu contraseña — Onyx Nómina".slice(0, 200),
    texto: [
      `Hola ${limite(datos.nombre, 120) || "usuario"}:`,
      "",
      "Recibimos una solicitud para restablecer tu contraseña.",
      `Abre este enlace: ${limite(datos.enlace, 500)}`,
      `El enlace vence en ${limite(datos.minutos, 10)} minutos y solo se puede usar una vez.`,
      "",
      "Si no fuiste tú, ignora este correo.",
    ].join("\n"),
  }),
  // Avisos colectivos: no se ofrecen en la vista previa del centro de correos
  // porque se generan solos al despedir o al pagar una nómina.
  AVISO_DESPIDO: (datos) => ({
    asunto: `Aviso de baja laboral — ${escaparHtml(limite(datos.nombre, 150))}`.slice(0, 200),
    texto: [
      `Estimado/a ${limite(datos.nombre, 120) || "equipo"}:`,
      "",
      `Se ha registrado la baja laboral de ${limite(datos.empleado, 150)}.`,
      `Motivo: ${limite(datos.motivo, 120)}`,
      `Fecha de despido: ${limite(datos.fecha, 40)}`,
      datos.nota ? `Observaciones: ${limite(datos.nota, 500)}` : null,
      "",
      "Atentamente,",
      limite(datos.contacto, 120) || "Departamento de Recursos Humanos",
    ]
      .filter((linea) => linea !== null)
      .join("\n"),
  }),
  AVISO_PAGO: (datos) => ({
    asunto: `Nómina pagada — ${escaparHtml(limite(datos.periodo, 170))}`.slice(0, 200),
    texto: [
      `Estimado/a ${limite(datos.nombre, 120) || "equipo"}:`,
      "",
      `Se ha completado el pago de la nómina correspondiente al período ${limite(datos.periodo, 170)}.`,
      `Fecha de pago: ${limite(datos.fechaPago, 40)}`,
      "",
      "Cada persona con recibo en este período recibe su comprobante por correo.",
      "",
      "Atentamente,",
      "Sistema de Nómina",
    ].join("\n"),
  }),
};

const EJEMPLOS = {
  RECIBO_PAGO: {
    nombre: "Ana <script>alert(1)</script> Díaz",
    periodo: "Quincena 2 de noviembre 2026",
    fechaPago: "2026-12-01",
    monto: "980.00",
    metodoPago: "Transferencia",
  },
  DESPIDO: {
    nombre: "Luis Gómez",
    motivo: "Renuncia",
    fecha: "2026-11-30",
    nota: "Entregar credenciales",
    contacto: "rrhh@tudominio.com",
  },
  RECUPERACION: {
    nombre: "Pedro Pérez",
    enlace: "https://app.example.test/restablecer?token=demo",
    minutos: "30",
  },
};

class PlantillaCorreoService {
  listar = () => PLANTILLAS.map((plantilla) => ({ ...plantilla }));

  construir = (clave, datos = {}) => {
    const fabricar = CUERPOS[clave];
    if (!fabricar) {
      throw new Error(`Plantilla desconocida: ${clave}.`);
    }
    const { asunto, texto } = fabricar(datos ?? {});
    return { asunto, texto, html: cuerpoHtml(texto, asunto) };
  };

  vistaPrevia = (clave, datos = {}) => {
    const fabricar = CUERPOS[clave];
    if (!fabricar) {
      throw new Error(`Plantilla desconocida: ${clave}.`);
    }
    const ejemplo = { ...EJEMPLOS[clave], ...(datos ?? {}) };
    return { clave, ...this.construir(clave, ejemplo) };
  };
}

export const plantillaCorreoService = new PlantillaCorreoService();
export { PlantillaCorreoService };
