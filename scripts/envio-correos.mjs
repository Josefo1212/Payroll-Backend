// Envía la cola de correos (outbox) sin SMTP y sin acoplar un proveedor al
// servidor. Uso:
//   pnpm correos -- --simular              solo imprime los pendientes
//   pnpm correos -- --proveedor falso      marca como enviados (pruebas)
//   pnpm correos -- --proveedor http       POST a CORREO_API_URL con fetch
//   pnpm correos -- --limite 10
//
// Requiere la migración 020 y DATABASE_URL. El contenido del correo ya fue
// armado por el BO: este script no decide destinatario ni arma el enlace.

import "dotenv/config";
import { db } from "../src/database/Database.js";

const argumentos = process.argv.slice(2);
const tiene = (nombre) => argumentos.includes(nombre);
const valor = (nombre, defecto) => {
  const indice = argumentos.indexOf(nombre);
  if (indice < 0) return defecto;
  const siguiente = argumentos[indice + 1];
  return siguiente && !siguiente.startsWith("--") ? siguiente : defecto;
};

const simular = tiene("--simular");
const proveedor = valor("--proveedor", "falso");
const limite = Number(valor("--limite", "20"));

if (!Number.isInteger(limite) || limite < 1 || limite > 100) {
  console.error("--limite debe ser un entero entre 1 y 100.");
  process.exit(1);
}
if (!["falso", "http"].includes(proveedor)) {
  console.error("--proveedor debe ser falso o http.");
  process.exit(1);
}

const apiUrl = process.env.CORREO_API_URL;
const apiKey = process.env.CORREO_API_KEY;
const remitente = process.env.CORREO_REMITENTE || "nomina@example.test";

if (!simular && proveedor === "http" && (!apiUrl || !apiKey)) {
  console.error(
    "CORREO_API_URL y CORREO_API_KEY son obligatorias con --proveedor http.",
  );
  process.exit(1);
}

const PENDIENTES = `
  SELECT id, destinatario, asunto, cuerpo
  FROM notificacion_correo
  WHERE estado = 'PENDIENTE'
  ORDER BY creado_en
  LIMIT $1
`;

const RECLAMAR = `
  UPDATE notificacion_correo
     SET estado = 'ENVIANDO'
   WHERE id = $1 AND estado = 'PENDIENTE'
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
    body: JSON.stringify({
      from: remitente,
      to: correo.destinatario,
      subject: correo.asunto,
      text: correo.cuerpo,
    }),
  });

  if (!respuesta.ok) {
    throw new Error(`HTTP ${respuesta.status} del proveedor de correo.`);
  }
};

const main = async () => {
  const { rows: pendientes } = await db.query(PENDIENTES, [limite]);

  if (simular) {
    for (const correo of pendientes) {
      console.log("----- CORREO SIMULADO -----");
      console.log(`Para: ${correo.destinatario}`);
      console.log(`Asunto: ${correo.asunto}`);
      console.log(correo.cuerpo);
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

    let estado = "ENVIADO";
    let error = null;
    try {
      if (proveedor === "http") {
        await enviarHttp(correo);
      }
    } catch (errorEnvio) {
      estado = "FALLIDO";
      error = String(errorEnvio?.message ?? errorEnvio).slice(0, 500);
      fallidos += 1;
      console.error(`Correo ${correo.id} falló: ${error}`);
    }

    if (estado === "ENVIADO") {
      enviados += 1;
    }
    await db.query(MARCAR, [correo.id, estado, proveedor, error]);
  }

  console.log(`Correos enviados: ${enviados}. Fallidos: ${fallidos}.`);
  if (fallidos > 0) {
    process.exitCode = 1;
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
