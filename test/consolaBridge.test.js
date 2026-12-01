import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger } from "../src/services/Logger.js";
import {
  instalarPuenteConsola,
  restaurarPuenteConsola,
} from "../src/services/ConsoleBridge.js";

const relojFijo = () => new Date("2026-11-30T19:10:00.000Z");

test("consola.log, warn y error se guardan con nivel y módulo", async () => {
  const directorio = await mkdtemp(join(tmpdir(), "consola-bridge-"));
  const archivo = join(directorio, "SystemLogs.txt");
  const registro = new Logger({ archivo, reloj: relojFijo });
  const salidas = [];
  const consola = {
    log: (...args) => salidas.push(["log", ...args]),
    warn: (...args) => salidas.push(["warn", ...args]),
    error: (...args) => salidas.push(["error", ...args]),
  };

  restaurarPuenteConsola();
  instalarPuenteConsola({ registro, consola });

  try {
    consola.log("Servidor iniciado en el puerto", 3000);
    consola.warn("Período sin horas", { periodoId: 7 });
    consola.log({ estado: "activo" });
    consola.error("No se pudo escribir", new Error("sin conexión"));
    await registro.vaciar();

    const lineas = (await readFile(archivo, "utf8")).trim().split("\n");
    assert.equal(lineas.length, 4);
    assert.match(
      lineas[0],
      /^2026-11-30T19:10:00\.000Z\|info\|consolaBridge\.test\.js\|Servidor iniciado en el puerto: 3000$/,
    );
    assert.match(
      lineas[1],
      /^2026-11-30T19:10:00\.000Z\|warn\|consolaBridge\.test\.js\|Período sin horas: \{ periodoId: 7 \}$/,
    );
    assert.match(
      lineas[2],
      /^2026-11-30T19:10:00\.000Z\|info\|consolaBridge\.test\.js\|\[ \{ estado: 'activo' \} \]$/,
    );
    assert.match(
      lineas[3],
      /^2026-11-30T19:10:00\.000Z\|error\|consolaBridge\.test\.js\|No se pudo escribir: Error: sin conexión$/,
    );
    assert.equal(salidas.length, 4);
  } finally {
    restaurarPuenteConsola();
    await rm(directorio, { recursive: true, force: true });
  }
});

test("los avisos emitidos por Node se registran como warn", async () => {
  const directorio = await mkdtemp(join(tmpdir(), "consola-warning-"));
  const archivo = join(directorio, "SystemLogs.txt");
  const registro = new Logger({ archivo, reloj: relojFijo });
  const consola = {
    log: () => {},
    warn: () => {},
    error: () => {},
  };

  restaurarPuenteConsola();
  instalarPuenteConsola({ registro, consola });

  try {
    consola.error("(node:1234) Warning: configuración SSL");
    await registro.vaciar();

    const contenido = await readFile(archivo, "utf8");
    assert.match(
      contenido,
      /^2026-11-30T19:10:00\.000Z\|warn\|consolaBridge\.test\.js\|\(node:1234\) Warning: configuración SSL\n$/,
    );
  } finally {
    restaurarPuenteConsola();
    await rm(directorio, { recursive: true, force: true });
  }
});

test("los cuatro campos del log se separan con | y se escapan los pipes internos", async () => {
  const directorio = await mkdtemp(join(tmpdir(), "logger-formato-"));
  const archivo = join(directorio, "SystemLogs.txt");
  const registro = new Logger({ archivo, reloj: relojFijo });

  try {
    await registro.info("prueba.js", "a | b", "x\\y | z");
    await registro.warn("prueba.js", "sin detalle");
    await registro.vaciar();

    const lineas = (await readFile(archivo, "utf8")).trim().split("\n");
    assert.deepEqual(lineas, [
      "2026-11-30T19:10:00.000Z|info|prueba.js|a \\| b: x\\\\y \\| z",
      "2026-11-30T19:10:00.000Z|warn|prueba.js|sin detalle",
    ]);
  } finally {
    await rm(directorio, { recursive: true, force: true });
  }
});

test("el puente se puede restaurar sin romper la consola", () => {
  const original = () => {};
  const consola = { log: original };
  restaurarPuenteConsola();
  instalarPuenteConsola({ consola });
  assert.notEqual(consola.log, original);
  restaurarPuenteConsola();
  assert.equal(consola.log, original);
});
