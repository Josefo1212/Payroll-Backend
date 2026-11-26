// Envía la cola de correos (outbox) sin acoplar un proveedor al servidor.
//   pnpm correos -- --simular
//   pnpm correos -- --proveedor falso
//   pnpm correos -- --proveedor http
//   pnpm correos -- --proveedor smtp
//   pnpm correos -- --proveedor smtp --bucle
//   pnpm correos -- --limite 10
//
// Requiere la migración 020 y DATABASE_URL. Los fallos con intentos < 5 vuelven
// a PENDIENTE con backoff; el bucle consulta la cola cada 60 s.

import "dotenv/config";
import { db } from "../src/database/Database.js";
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
} from "../src/services/CorreoEnvioService.js";

const opciones = leerOpciones(process.argv.slice(2));
const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const apiUrl = process.env.CORREO_API_URL;
const apiKey = process.env.CORREO_API_KEY;
const remitente = process.env.CORREO_REMITENTE || "nomina@example.test";
let smtp = null;

const PENDIENTES = `
  SELECT id, destinatario, asunto, cuerpo, estado, intentos,
         tipo, referencia_id, adjunto_nombre, adjunto
  FROM notificacion_correo
  WHERE estado = 'PENDIENTE'
     OR (estado = 'FALLIDO' AND intentos < ${REINTENTOS_MAX})
  ORDER BY creado_en
  LIMIT $1
`;

const RECLAMAR = `
  UPDATE notificacion_correo
     SET estado = 'ENVIANDO'
   WHERE id = $1
     AND estado IN ('PENDIENTE', 'FALLIDO')
     AND intentos < ${REINTENTOS_MAX}
  RETURNING id
`;

const MARCAR = `
  UPDATE notificacion_correo
      SET estado = $2,
          proveedor = $3,
          intentos = intentos + 1,
          ultimo_error = $4,
          enviado_en = CASE WHEN $2 = 'ENVIADO' THEN NOW() ELSE NULL END
    WHERE id = $1
`;

const enviarHttp = async (correo) => {
  const respuesta = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(mensajeHttp(correo, remitente)),
  });

  if (!respuesta.ok) {
    throw new Error(`HTTP ${respuesta.status} del proveedor de correo.`);
  }
};

const enviarSmtp = async (correo) => {
  const modulo = await import("nodemailer");
  const nodemailer = modulo.default ?? modulo;
  const transporte = nodemailer.createTransport(smtp.transport);
  try {
    await transporte.sendMail(mensajeSmtp(correo, smtp.remitente));
  } finally {
    transporte.close?.();
  }
};

const procesar = async () => {
  const { rows: pendientes } = await db.query(PENDIENTES, [opciones.limite]);

  if (opciones.simular) {
    for (const correo of pendientes) {
      console.log("----- CORREO SIMULADO -----");
      console.log(`Para: ${correo.destinatario}`);
      console.log(`Asunto: ${correo.asunto}`);
      console.log(correo.cuerpo);
      if (correo.adjunto_nombre) {
        console.log(`Adjunto: ${correo.adjunto_nombre}`);
      }
    }
    console.log(`Pendientes: ${pendientes.length}. Ninguno fue marcado como enviado.`);
    return;
  }

  let enviados = 0;
  let fallidos = 0;

  for (const correo of pendientes) {
    const reclamado = await db.query(RECLAMAR, [correo.id]);
    if (reclamado.rowCount === 0) {
      continue;
    }

    if (debeReintentar(correo.estado, correo.intentos)) {
      await pausa(retardo(correo.intentos));
    }

    let estado = "ENVIADO";
    let error = null;
    try {
      if (opciones.proveedor === "http") {
        await enviarHttp(correo);
      } else if (opciones.proveedor === "smtp") {
        await enviarSmtp(correo);
      }
    } catch (errorEnvio) {
      estado = debeReintentar("FALLIDO", Number(correo.intentos) + 1)
        ? "PENDIENTE"
        : "FALLIDO";
      error = String(errorEnvio?.message ?? errorEnvio).slice(0, 500);
      fallidos += 1;
      console.error(`Correo ${correo.id} falló: ${error}`);
    }

    if (estado === "ENVIADO") {
      enviados += 1;
    }
    await db.query(MARCAR, [correo.id, estado, opciones.proveedor, error]);
  }

  console.log(`Correos enviados: ${enviados}. Fallidos: ${fallidos}.`);
  if (fallidos > 0) {
    process.exitCode = 1;
  }
};

const main = async () => {
  validarOpciones(opciones);

  if (!opciones.simular && opciones.proveedor === "http" && (!apiUrl || !apiKey)) {
    throw new Error(
      "CORREO_API_URL y CORREO_API_KEY son obligatorias con --proveedor http.",
    );
  }
  if (!opciones.simular && opciones.proveedor === "smtp") {
    smtp = configuracionSmtp();
  }

  if (!opciones.bucle || opciones.simular) {
    await procesar();
    return;
  }

  let activo = true;
  const detener = () => {
    activo = false;
  };
  process.on("SIGINT", detener);
  process.on("SIGTERM", detener);

  while (activo) {
    await procesar();
    if (activo) {
      await pausa(INTERVALO_BUCLE_MS);
    }
  }
};

try {
  await main();
} catch (error) {
  console.error("No se pudo procesar la cola de correos:", error?.message ?? error);
  process.exitCode = 1;
} finally {
  await db.pool.end();
}
