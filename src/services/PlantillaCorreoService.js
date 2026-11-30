// Las plantillas viven en el backend para que la vista previa del front y el
// correo que se encola usen exactamente el mismo texto. Si el texto se armara
// en el navegador, el modal podría mostrar una cosa y el worker entregar otra.
//
// Los códigos de la BD (RENUNCIA, TRANSFERENCIA) y las fechas ISO no son
// presentables: se traducen aquí, antes de interpolarlos. Los valores vienen
// de la BD o del cliente, así que se escapan al armar el HTML.

const MOTIVOS = {
  RENUNCIA: "Renuncia voluntaria",
  DESPIDO_JUSTIFICADO: "Despido justificado",
  DESPIDO_INJUSTIFICADO: "Despido injustificado",
  FIN_DE_CONTRATO: "Fin de contrato",
  JUBILACION: "Jubilación",
  FALLECIMIENTO: "Fallecimiento",
};

const METODOS_PAGO = {
  TRANSFERENCIA: "Transferencia bancaria",
  PAGO_MOVIL: "Pago móvil",
  EFECTIVO: "Efectivo",
  CHEQUE: "Cheque",
};

const DINERO = new Intl.NumberFormat("es-VE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const PLANTILLAS = [
  {
    clave: "RECIBO_PAGO",
    nombre: "Recibo de pago",
    descripcion: "Aviso de pago con el detalle del período y el recibo adjunto.",
    campos: ["nombre", "periodo", "fechaPago", "monto", "metodoPago"],
  },
  {
    clave: "DESPIDO",
    nombre: "Notificación de culminación laboral",
    descripcion: "Comunicación individual de baja laboral con motivo, fecha y contacto de RRHH.",
    campos: ["nombre", "motivo", "fecha", "nota", "contacto"],
  },
  {
    clave: "RECUPERACION",
    nombre: "Recuperación de contraseña",
    descripcion: "Enlace de un solo uso para restablecer la contraseña.",
    campos: ["nombre", "enlace", "minutos"],
  },
];

export const escaparHtml = (valor) =>
  String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const limite = (valor, maximo) => String(valor ?? "").trim().slice(0, maximo);

// El asunto también se interpola: escapar solo el cuerpo dejaría HTML en la
// línea que el lector ve primero en su bandeja de entrada.
const asuntoParte = (valor, maximo) =>
  escaparHtml(limite(valor, maximo)).slice(0, maximo);

const limpiar = (valor, defecto = "") => {
  const texto = typeof valor === "string" ? valor.trim() : "";
  return texto || defecto;
};

// El front manda fechas ISO; la empresa opera en Venezuela y el correo se
// lee en dd/mm/aaaa. No se usa toLocaleDateString para que el servidor no
// cambie el formato según su zona horaria.
const formatearFecha = (valor, defecto = "la fecha indicada") => {
  if (!valor) {
    return defecto;
  }
  const partes = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(valor));
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : String(valor);
};

export const formatearMonto = (valor) => {
  const numero = Number(valor);
  return Number.isFinite(numero) ? DINERO.format(numero) : limpiar(valor, "el monto registrado");
};

export const motivoLegible = (valor) =>
  MOTIVOS[String(valor ?? "").trim().toUpperCase()] ?? limpiar(valor, "el motivo registrado");

export const metodoPagoLegible = (valor) =>
  METODOS_PAGO[String(valor ?? "").trim().toUpperCase()] ?? limpiar(valor, "el método registrado");

// `titulo` ya viene de asuntoParte: escaparlo de nuevo mostraría entidades en
// la cabecera HTML en vez del texto que se ve en el asunto del correo.
const htmlDesdeParrafos = (titulo, parrafos) => {
  const cuerpo = parrafos
    .filter(Boolean)
    .map(
      (parrafo) =>
        `<p style="margin:0 0 14px;line-height:1.6;">${escaparHtml(parrafo)}</p>`,
    )
    .join("");

  return `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#f8fafc;">
    <div style="max-width:560px;margin:0 auto;padding:28px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
      <h1 style="margin:0 0 20px;font-size:20px;line-height:1.3;">${titulo}</h1>
      ${cuerpo}
      <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5;">
        Este mensaje fue generado automáticamente por el Sistema de Nómina.
      </p>
    </div>
  </body>
</html>`;
};

const armar = (asunto, parrafos) => ({
  asunto: String(asunto).slice(0, 200),
  texto: parrafos.filter(Boolean).join("\n\n"),
  html: htmlDesdeParrafos(asunto, parrafos),
});

const CUERPOS = {
  RECIBO_PAGO: (datos) => {
    const nombre = limpiar(datos.nombre, "empleado/a");
    const periodo = limpiar(datos.periodo, "el período");
    const fechaPago = formatearFecha(datos.fechaPago, "la fecha de pago");
    const monto = formatearMonto(datos.monto);
    const metodoPago = metodoPagoLegible(datos.metodoPago);
    const adjunto = Boolean(datos.adjunto);
    const asunto = `Recibo de pago — ${asuntoParte(periodo, 170)}`;
    return armar(asunto, [
      `Hola ${limite(nombre, 120)},`,
      `Tu recibo de pago del período ${limite(periodo, 170)} ya está disponible.`,
      `Fecha de pago: ${fechaPago}`,
      `Monto neto: ${limite(monto, 40)}`,
      `Método de pago: ${limite(metodoPago, 60)}`,
      adjunto
        ? "El recibo en PDF se adjunta a este mensaje."
        : "Puedes consultar el detalle en el sistema.",
      "Atentamente,",
      "Sistema de Nómina",
    ]);
  },
  DESPIDO: (datos) => {
    const nombre = limpiar(datos.nombre, "colaborador/a");
    const motivo = motivoLegible(datos.motivo);
    const fecha = formatearFecha(datos.fecha);
    const nota = limite(datos.nota, 500);
    const contacto = limpiar(
      datos.contacto,
      process.env.EMPRESA_CONTACTO_RRHH || "Departamento de Recursos Humanos",
    );
    return armar("Notificación de culminación laboral", [
      `Estimado/a ${limite(nombre, 120)},`,
      `Por medio de la presente le informamos que, con fecha ${fecha}, culmina su relación laboral con la empresa por motivo de ${limite(motivo, 120)}.`,
      nota ? `Observaciones: ${nota}` : null,
      `Si tiene alguna duda sobre su liquidación o sus documentos, puede comunicarse con ${limite(contacto, 120)}.`,
      "Agradecemos su tiempo y dedicación durante su permanencia en la empresa.",
    ]);
  },
  RECUPERACION: (datos) =>
    armar("Restablece tu contraseña — Onyx Nómina", [
      `Hola ${limite(limpiar(datos.nombre, "usuario"), 120)}:`,
      "Recibimos una solicitud para restablecer tu contraseña.",
      `Abre este enlace: ${limite(datos.enlace, 500)}`,
      `El enlace vence en ${limite(datos.minutos, 10)} minutos y solo se puede usar una vez.`,
      "Si no fuiste tú, ignora este correo.",
    ]),
  // Los avisos colectivos no se ofrecen en la vista previa del centro de
  // correos: se generan solos cuando se pide explícitamente el opt-in.
  AVISO_DESPIDO: (datos) => {
    // `nombre` es quien recibe el aviso; `empleado` es quien se va. Mezclarlos
    // diría al equipo que el destinatario fue despedido.
    const destinatario = limpiar(datos.nombre, "equipo");
    const empleado = limpiar(datos.empleado ?? datos.nombre, "la persona indicada");
    const motivo = motivoLegible(datos.motivo);
    const fecha = formatearFecha(datos.fecha);
    const nota = limite(datos.nota, 500);
    return armar(`Aviso al personal: culminación laboral de ${asuntoParte(empleado, 120)}`, [
      `Estimado/a ${limite(destinatario, 120)},`,
      `Se informa que ${limite(empleado, 150)} culminó su relación laboral con la empresa con fecha ${fecha}. Motivo: ${limite(motivo, 120)}.`,
      nota ? `Observaciones: ${nota}` : null,
      "Cualquier consulta sobre sus procesos pendientes debe dirigirse al departamento de Recursos Humanos.",
    ]);
  },
  AVISO_PAGO: (datos) => {
    const periodo = limpiar(datos.periodo, "el período");
    const fechaPago = formatearFecha(datos.fechaPago, "la fecha de pago");
    const destinatario = limpiar(datos.nombre, "equipo");
    return armar(`Aviso al personal: nómina pagada — ${asuntoParte(periodo, 170)}`, [
      `Estimado/a ${limite(destinatario, 120)},`,
      `Se informa que la nómina del período ${limite(periodo, 170)} fue pagada el ${fechaPago}.`,
      "Puedes consultar tu recibo y su detalle en el sistema.",
    ]);
  },
};

const EJEMPLOS = {
  RECIBO_PAGO: {
    nombre: "Ana <script>alert(1)</script> Díaz",
    periodo: "Quincena 2 de noviembre 2026",
    fechaPago: "2026-12-01",
    monto: "980.00",
    metodoPago: "TRANSFERENCIA",
  },
  DESPIDO: {
    nombre: "Luis Gómez",
    motivo: "RENUNCIA",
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
    return fabricar(datos ?? {});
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
