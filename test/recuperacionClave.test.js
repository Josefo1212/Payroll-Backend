import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import { Recovery } from "../src/bo/Session/Recovery.js";
import { queries } from "../src/bo/Session/loader.js";
import { tokenService } from "../src/services/TokenService.js";
import { ErrorNegocio } from "../src/errors/ErrorNegocio.js";
import { Security } from "../src/security/Security.js";

const USUARIO_ID = "99999999-9999-4999-8999-999999999999";
const CORREO = "ana@ejemplo.test";
const TOKEN_VALIDO = "a".repeat(43);
const CLAVE_NUEVA = "NuevaClave123";

// Base falsa que conoce solo las consultas de la recuperación. No hay BD real.
const crearDb = ({
  correo = CORREO,
  activo = true,
  expiraEn = new Date(Date.now() + 30 * 60_000),
  usadoEn = null,
  existeToken = true,
  intentosPrevios = 0,
} = {}) => {
  const llamadas = [];
  const estado = {
    intentos: intentosPrevios,
    tokenHash: null,
    claveHash: null,
    notificaciones: [],
    tokensRevocados: 0,
    sesionesBorradas: 0,
  };

  const filaRecuperacion = {
    id: "rec-1",
    usuario_id: USUARIO_ID,
    expira_en: expiraEn,
    usado_en: usadoEn,
    activo,
    email: correo,
  };

  const db = {
    llamadas,
    estado,
    transaction: async (fn) => fn(db),
    query: async (texto, params = []) => {
      llamadas.push({ texto, params });

      if (texto === queries.contarIntentosRecuperacion) {
        return { rows: [{ total: estado.intentos }], rowCount: 1 };
      }
      if (texto === queries.insertarIntentoRecuperacion) {
        estado.intentos += 1;
        return { rows: [], rowCount: 1 };
      }
      if (texto === queries.buscarUsuarioPorCorreo) {
        return {
          rows: correo ? [{ id: USUARIO_ID, activo, email: correo }] : [],
          rowCount: correo ? 1 : 0,
        };
      }
      if (texto === queries.invalidarRecuperacionesDeUsuario) {
        return { rows: [], rowCount: 1 };
      }
      if (texto === queries.insertarRecuperacion) {
        estado.tokenHash = params[1];
        return { rows: [{ id: "rec-1" }], rowCount: 1 };
      }
      if (texto === queries.insertarNotificacion) {
        estado.notificaciones.push({
          tipo: params[0],
          destinatario: params[1],
          asunto: params[2],
          cuerpo: params[3],
        });
        return { rows: [{ id: "not-1" }], rowCount: 1 };
      }
      if (texto === queries.buscarRecuperacionPorHash) {
        const coincide =
          existeToken && params[0] === tokenService.hashToken(TOKEN_VALIDO);
        return { rows: coincide ? [filaRecuperacion] : [], rowCount: coincide ? 1 : 0 };
      }
      if (texto === queries.buscarRecuperacionParaConsumir) {
        const coincide =
          existeToken && params[0] === tokenService.hashToken(TOKEN_VALIDO);
        return { rows: coincide ? [filaRecuperacion] : [], rowCount: coincide ? 1 : 0 };
      }
      if (texto === queries.actualizarClavePorRecuperacion) {
        estado.claveHash = params[1];
        return { rows: [{ id: params[0] }], rowCount: 1 };
      }
      if (texto === queries.revokeAllUserTokens) {
        estado.tokensRevocados += 1;
        return { rows: [], rowCount: 1 };
      }
      if (texto === queries.borrarSesionesDeUsuario) {
        estado.sesionesBorradas += 1;
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };

  return db;
};

const crearBo = (opciones = {}, inicial = {}) => {
  const db = crearDb(opciones);
  const req = { ip: "127.0.0.1", ...inicial };
  return { bo: new Recovery(db, req), db, req };
};

test("solicitar rechaza un correo inválido antes de tocar la BD", async () => {
  const { bo, db } = crearBo();

  for (const correo of ["", "sin-arroba", null, "a".repeat(121) + "@x.test"]) {
    await assert.rejects(() => bo.solicitar(correo), (error) => {
      assert.ok(error instanceof ErrorNegocio);
      assert.equal(error.status, 400);
      return true;
    });
  }
  assert.equal(db.llamadas.length, 0);
});

test("solicitar cuenta existente guarda solo el hash y encola el enlace", async () => {
  const { bo, db } = crearBo();

  const resultado = await bo.solicitar(`  ${CORREO.toUpperCase()}  `);

  assert.equal(resultado.ok, true);
  assert.match(db.estado.tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(db.estado.notificaciones.length, 1);

  const correo = db.estado.notificaciones[0];
  assert.equal(correo.tipo, "RECUPERACION_CLAVE");
  assert.equal(correo.destinatario, CORREO);
  assert.match(correo.cuerpo, /\/recuperar-clave\?token=/);
  assert.match(correo.cuerpo, /vence en 30 minutos/);

  // El token viaja en el enlace, pero en la BD solo queda su hash.
  const tokenDelEnlace = /token=([A-Za-z0-9_-]+)/.exec(correo.cuerpo)[1];
  assert.equal(db.estado.tokenHash, tokenService.hashToken(tokenDelEnlace));
  assert.notEqual(db.estado.tokenHash, tokenDelEnlace);
});

test("solicitar cuenta inexistente responde igual y no encola nada", async () => {
  const { bo, db } = crearBo({ correo: null });

  const resultado = await bo.solicitar("nadie@ejemplo.test");

  assert.equal(resultado.ok, true);
  assert.match(resultado.mensaje, /Si la cuenta existe/);
  assert.equal(db.estado.tokenHash, null);
  assert.equal(db.estado.notificaciones.length, 0);
  assert.equal(db.estado.intentos, 1, "el intento sí se registra para limitar el abuso");
});

test("solicitar limita a tres peticiones por ventana", async () => {
  const { bo } = crearBo({ intentosPrevios: 3 });

  await assert.rejects(() => bo.solicitar(CORREO), (error) => {
    assert.equal(error.status, 429);
    assert.match(error.message, /Demasiadas solicitudes/);
    return true;
  });
});

test("verificar distingue un token vigente de uno vencido, usado o ajeno", async () => {
  const vigente = crearBo();
  assert.deepEqual(await vigente.bo.verificar(TOKEN_VALIDO), { valida: true });

  const vencido = crearBo({ expiraEn: new Date(Date.now() - 1000) });
  assert.deepEqual(await vencido.bo.verificar(TOKEN_VALIDO), { valida: false });

  const usado = crearBo({ usadoEn: new Date() });
  assert.deepEqual(await usado.bo.verificar(TOKEN_VALIDO), { valida: false });

  const ajeno = crearBo({ existeToken: false });
  assert.deepEqual(await ajeno.bo.verificar(TOKEN_VALIDO), { valida: false });
});

test("verificar rechaza un token con formato inválido", async () => {
  const { bo } = crearBo();

  await assert.rejects(() => bo.verificar("no-es-un-token"), (error) => {
    assert.equal(error.status, 400);
    assert.match(error.message, /no es válido/);
    return true;
  });
});

test("restablecer valida token y clave antes de tocar la BD", async () => {
  const { bo, db } = crearBo();

  await assert.rejects(
    () => bo.restablecer("corto", CLAVE_NUEVA),
    (error) => error.status === 400,
  );
  await assert.rejects(
    () => bo.restablecer(TOKEN_VALIDO, "corta"),
    (error) => error.status === 400,
  );
  assert.equal(db.llamadas.length, 0);
});

test("restablecer cambia la clave, revoca sesiones y avisa por correo", async () => {
  const { bo, db, req } = crearBo({}, { res: { clearCookie: (...args) => req.cookies.push(args) } });
  req.cookies = [];

  const resultado = await bo.restablecer(TOKEN_VALIDO, CLAVE_NUEVA);

  assert.deepEqual(resultado, { ok: true });
  assert.equal(await bcrypt.compare(CLAVE_NUEVA, db.estado.claveHash), true);
  assert.equal(db.estado.tokensRevocados, 1);
  assert.equal(db.estado.sesionesBorradas, 1);
  assert.equal(db.estado.notificaciones.length, 1);
  assert.equal(db.estado.notificaciones[0].destinatario, CORREO);
  assert.match(db.estado.notificaciones[0].asunto, /actualizada/);
  assert.deepEqual(
    req.cookies.map(([nombre]) => nombre),
    ["access_token", "refresh_token"],
  );
});

test("restablecer con token vencido no cambia la clave", async () => {
  const { bo, db } = crearBo({ expiraEn: new Date(Date.now() - 1000) });

  await assert.rejects(() => bo.restablecer(TOKEN_VALIDO, CLAVE_NUEVA), (error) => {
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(db.estado.claveHash, null);
  assert.equal(db.estado.notificaciones.length, 0);
});

test("executeMethod autoriza la recuperación anónima pero no otros métodos", async () => {
  const db = crearDb();
  const seguridad = new Security(db);
  const sobre = { subsystem: "Session", class: "Recovery" };

  const permitido = await seguridad.executeMethod(
    { ...sobre, method: "verificar", params: [TOKEN_VALIDO] },
    {},
  );
  assert.equal(permitido.status, 200);
  assert.deepEqual(permitido.body, { valida: true });

  const denegado = await seguridad.executeMethod(
    { ...sobre, method: "borrar", params: [] },
    {},
  );
  assert.equal(denegado.status, 401);
});
