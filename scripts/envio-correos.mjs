// Envoltorio de CorreoWorker.procesarAhora(). El worker del servidor ya envía
// solo; este script queda para ejecutar una pasada manual (o simular).
//   pnpm correos -- --simular
//   pnpm correos -- --proveedor consola
//   pnpm correos -- --proveedor smtp --bucle
//   pnpm correos -- --periodo <uuid>

import "dotenv/config";

const argumentos = process.argv.slice(2);
const valorDe = (nombre, defecto = null) => {
  const indice = argumentos.indexOf(nombre);
  if (indice < 0) {
    return defecto;
  }
  const siguiente = argumentos[indice + 1];
  return siguiente && !siguiente.startsWith("--") ? siguiente : defecto;
};

if (argumentos.includes("--proveedor")) {
  process.env.CORREO_PROVEEDOR = valorDe("--proveedor", "desactivado");
}
if (argumentos.includes("--limite")) {
  process.env.CORREO_LOTE = valorDe("--limite", "10");
}

const { db } = await import("../src/database/Database.js");
const { leerOpciones, validarOpciones } = await import(
  "../src/services/CorreoEnvioService.js"
);

const SIMULAR = `
  SELECT id, destinatario, asunto, cuerpo, adjunto_nombre
    FROM notificacion_correo
   WHERE estado = 'PENDIENTE'
      OR (estado = 'FALLIDO' AND intentos < $2)
   ORDER BY creado_en
   LIMIT $1
`;

const main = async () => {
  const opciones = leerOpciones(argumentos);
  validarOpciones(opciones);
  const periodoId = valorDe("--periodo");
  const idsTexto = valorDe("--ids");
  const ids = idsTexto
    ? idsTexto.split(",").map((id) => id.trim()).filter(Boolean)
    : null;

  if (opciones.simular) {
    const { rows } = await db.query(SIMULAR, [opciones.limite, Number(process.env.CORREO_MAX_INTENTOS || 5)]);
    for (const correo of rows) {
      console.log("----- CORREO SIMULADO -----");
      console.log(`Para: ${correo.destinatario}`);
      console.log(`Asunto: ${correo.asunto}`);
      console.log(correo.cuerpo);
      if (correo.adjunto_nombre) {
        console.log(`Adjunto: ${correo.adjunto_nombre}`);
      }
    }
    console.log(`Pendientes: ${rows.length}. Ninguno fue marcado como enviado.`);
    return;
  }

  const { correoWorker } = await import("../src/services/CorreoWorker.js");
  const resultado = await correoWorker.procesarAhora({
    periodoId,
    ids: ids?.length ? ids : null,
  });
  console.log(
    `Correos enviados: ${resultado.enviados}. Fallidos: ${resultado.fallidos}. ` +
      `Pendientes: ${resultado.pendientes}.`,
  );
  if (resultado.fallidos > 0) {
    process.exitCode = 1;
  }

  if (!opciones.bucle) {
    return;
  }

  const pausa = Number(process.env.CORREO_INTERVALO_MS || 10_000);
  let activo = true;
  const detener = () => {
    activo = false;
  };
  process.on("SIGINT", detener);
  process.on("SIGTERM", detener);

  while (activo) {
    await new Promise((resolve) => setTimeout(resolve, pausa));
    if (activo) {
      await correoWorker.procesarAhora({ periodoId });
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
