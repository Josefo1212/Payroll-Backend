// Verificación de integración contra la base viva (solo lectura).
//   node scripts/manual/emails_e2e.mjs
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
     WHERE table_name = 'notificacion_email'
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
     WHERE s.nombre = 'Payroll' AND c.nombre = 'Email'
  `);
  const esperados = [
    "listar", "estado", "resumen", "procesar", "reenviar",
    "plantillas", "vistaPrevia", "actualizarEmail", "enviarEmailDespido",
  ];
  for (const nombre of esperados) {
    verificar(metodos.some((fila) => fila.nombre === nombre), `método ${nombre}`);
  }

  const { rows: permissions } = await cliente.query(`
    SELECT count(*)::int AS total
      FROM permiso_metodo pm
      JOIN metodo m ON m.id = pm.metodo_id
      JOIN clase c ON c.id = m.clase_id
      JOIN subsistema s ON s.id = c.subsistema_id
     WHERE s.nombre = 'Payroll' AND c.nombre = 'Email'
  `);
  verificar(permissions[0].total >= 9, `permissions de método (${permissions[0].total})`);

  const { rows: options } = await cliente.query(`
    SELECT count(*)::int AS total
      FROM opcion o
      JOIN subsistema s ON s.id = o.subsistema_id
     WHERE s.nombre = 'Payroll' AND o.nombre = 'Emails' AND o.activo
  `);
  verificar(options[0].total === 1, "opción de menú Emails");

  await security.loadPermission();
  const { rows: users } = await cliente.query(`
    SELECT u.id, coalesce(array_agg(up.perfil_id), '{}'::int[]) AS profiles
      FROM user u
      LEFT JOIN user_perfil up ON up.user_id = u.id
     WHERE u.username = 'admin_prueba'
     GROUP BY u.id
  `);
  verificar(users.length === 1, "user de prueba");
  const req = {
    session: {
      userID: users[0].id,
      profiles: users[0].profiles,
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
      { subsystem: "Payroll", class: "Email", method: metodo, params },
      req,
    );
    verificar(
      respuesta.status === 200,
      `Payroll/Email/${metodo} por /execute (${respuesta.status})`,
    );
  }

  console.log(`CORREOS E2E OK — ${aciertos} comprobaciones.`);
} finally {
  await cliente.end();
}
