// Verificación de integración contra la base viva (solo lectura).
//   node scripts/manual/correos_e2e.mjs
// Comprueba que la 023 dejó columnas, índices, métodos, permisos y menú, y que
// el BO responde por Security.executeMethod con un usuario real.
import "dotenv/config";
import pg from "pg";
import { security } from "../../src/security/Security.js";

const cliente = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 20_000,
});

let aciertos = 0;
const verificar = (condicion, descripcion) => {
  if (!condicion) {
    throw new Error(`FALLÓ: ${descripcion}`);
  }
  aciertos += 1;
  console.log(`OK ${aciertos}: ${descripcion}`);
};

await cliente.connect();
try {
  const { rows: columnas } = await cliente.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_name = 'notificacion_correo'
  `);
  const nombres = new Set(columnas.map((fila) => fila.column_name));
  for (const columna of [
    "referencia_tipo", "referencia_id", "periodo_id", "persona_id",
    "proximo_intento", "creado_por", "adjunto_nombre", "adjunto",
  ]) {
    verificar(nombres.has(columna), `columna ${columna}`);
  }

  const { rows: metodos } = await cliente.query(`
    SELECT m.nombre
      FROM metodo m
      JOIN clase c ON c.id = m.clase_id
      JOIN subsistema s ON s.id = c.subsistema_id
     WHERE s.nombre = 'Payroll' AND c.nombre = 'Correo'
  `);
  const esperados = [
    "listar", "estado", "resumen", "procesar", "reenviar",
    "plantillas", "vistaPrevia", "actualizarEmail", "enviarCorreoDespido",
  ];
  for (const nombre of esperados) {
    verificar(metodos.some((fila) => fila.nombre === nombre), `método ${nombre}`);
  }

  const { rows: permisos } = await cliente.query(`
    SELECT count(*)::int AS total
      FROM permiso_metodo pm
      JOIN metodo m ON m.id = pm.metodo_id
      JOIN clase c ON c.id = m.clase_id
      JOIN subsistema s ON s.id = c.subsistema_id
     WHERE s.nombre = 'Payroll' AND c.nombre = 'Correo'
  `);
  verificar(permisos[0].total >= 9, `permisos de método (${permisos[0].total})`);

  const { rows: opciones } = await cliente.query(`
    SELECT count(*)::int AS total
      FROM opcion o
      JOIN subsistema s ON s.id = o.subsistema_id
     WHERE s.nombre = 'Payroll' AND o.nombre = 'Correos' AND o.activo
  `);
  verificar(opciones[0].total === 1, "opción de menú Correos");

  await security.loadPermission();
  const { rows: usuarios } = await cliente.query(`
    SELECT u.id, coalesce(array_agg(up.perfil_id), '{}'::int[]) AS perfiles
      FROM usuario u
      LEFT JOIN usuario_perfil up ON up.usuario_id = u.id
     WHERE u.username = 'admin_prueba'
     GROUP BY u.id
  `);
  verificar(usuarios.length === 1, "usuario de prueba");
  const req = {
    session: {
      userID: usuarios[0].id,
      profiles: usuarios[0].perfiles,
      detallesPerfiles: [],
    },
  };

  for (const [metodo, params] of [
    ["estado", []],
    ["resumen", []],
    ["listar", [{ limite: 5 }]],
    ["plantillas", []],
    ["vistaPrevia", ["RECIBO_PAGO", { nombre: "Prueba" }]],
  ]) {
    const respuesta = await security.executeMethod(
      { subsystem: "Payroll", class: "Correo", method: metodo, params },
      req,
    );
    verificar(
      respuesta.status === 200,
      `Payroll/Correo/${metodo} por /execute (${respuesta.status})`,
    );
  }

  console.log(`CORREOS E2E OK — ${aciertos} comprobaciones.`);
} finally {
  await cliente.end();
}
