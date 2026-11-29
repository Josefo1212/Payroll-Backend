// Verificación real y de solo lectura de la disponibilidad temprana.
//   node scripts/manual/registro_disponibilidad_e2e.mjs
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
  const { rows } = await cliente.query(`
    SELECT u.username, p.cedula, p.email
      FROM usuario u JOIN persona p ON p.id = u.persona_id
     WHERE u.username = 'admin_prueba'
  `);
  verificar(rows.length === 1, "usuario de prueba con persona");
  const existente = rows[0];

  const sobre = (params) => ({
    subsystem: "Security",
    class: "User",
    method: "verificarDisponibilidad",
    params: [params],
  });

  const ocupado = await security.executeMethod(sobre({ username: existente.username }), {});
  verificar(ocupado.status === 200, "consulta anónima por /execute (200)");
  verificar(ocupado.body.conflictos.includes("username"), "username ocupado detectado");
  verificar(ocupado.body.campos.username.disponible === false, "detalle por campo");

  const libre = `libre_${Date.now()}`;
  const disponible = await security.executeMethod(sobre({ username: libre }), {});
  verificar(disponible.status === 200, "segunda consulta anónima (200)");
  verificar(disponible.body.disponible === true, `username libre ${libre}`);

  const porCorreo = await security.executeMethod(sobre({ email: existente.email }), {});
  verificar(porCorreo.body.conflictos.includes("email"), "email ocupado detectado");

  console.log(`REGISTRO DISPONIBILIDAD E2E OK — ${aciertos} comprobaciones.`);
} finally {
  await cliente.end();
}
