import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Logger, logger } from "../src/services/Logger.js";

const relojFijo = () => new Date("2026-11-30T18:05:09.123Z");

const crearLogger = async () => {
  const directorio = await mkdtemp(join(tmpdir(), "logger-"));
  const archivo = join(directorio, "SystemLogs.txt");
  return { logger: new Logger({ archivo, reloj: relojFijo }), archivo, directorio };
};

test("el logger crea el archivo y escribe fecha, nivel, módulo y mensaje", async () => {
  const { logger: registro, archivo, directorio } = await crearLogger();
  try {
    await registro.info("Server", "Servidor iniciado");
    await registro.vaciar();

    const contenido = await readFile(archivo, "utf8");
    assert.equal(
      contenido,
      "2026-11-30 14:05:09.123|info|Server|Servidor iniciado\n",
    );
  } finally {
    await rm(directorio, { recursive: true, force: true });
  }
});

test("registra warn y error con el detalle en el último campo", async () => {
  const { logger: registro, archivo, directorio } = await crearLogger();
  try {
    await registro.warn("Payroll", "Período sin horas", { periodoId: 7 });
    await registro.error("BD", "Consulta fallida", new Error("sin conexión"));
    await registro.vaciar();

    const lineas = (await readFile(archivo, "utf8")).trim().split("\n");
    assert.equal(lineas.length, 2);
    assert.match(
      lineas[0],
      /^[\d :.-]+\|warn\|Payroll\|Período sin horas: \{ periodoId: 7 \}$/,
    );
    assert.match(
      lineas[1],
      /^[\d :.-]+\|error\|BD\|Consulta fallida: Error: sin conexión$/,
    );
  } finally {
    await rm(directorio, { recursive: true, force: true });
  }
});

test("un mensaje con saltos de línea no rompe el formato de una línea por log", async () => {
  const { logger: registro, archivo, directorio } = await crearLogger();
  try {
    await registro.info("Session", "Login\nfallido");
    await registro.vaciar();

    const contenido = await readFile(archivo, "utf8");
    assert.equal(contenido.split("\n").length, 2);
    assert.match(contenido, /Login fallido\n$/);
  } finally {
    await rm(directorio, { recursive: true, force: true });
  }
});

test("rechaza niveles desconocidos y expone una instancia lista para usar", () => {
  const registro = new Logger({ archivo: join(tmpdir(), "no-creado.txt") });
  const raizProyecto = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const archivoEsperado = process.env.LOG_FILE
    ? resolve(raizProyecto, process.env.LOG_FILE)
    : resolve(raizProyecto, "Logs", "SystemLogs.txt");

  assert.throws(() => registro.registrar("debug", "Server", "mensaje"), /no válido/);
  assert.equal(typeof logger.info, "function");
  assert.equal(typeof logger.warn, "function");
  assert.equal(typeof logger.error, "function");
  assert.equal(logger.archivo, archivoEsperado);
});

test("crea la carpeta Logs aunque no exista", async () => {
  const directorio = await mkdtemp(join(tmpdir(), "logger-anidado-"));
  const archivo = join(directorio, "Logs", "SystemLogs.txt");
  const registro = new Logger({ archivo, reloj: relojFijo });
  try {
    await registro.info("Server", "Archivo creado");
    await registro.vaciar();

    const contenido = await readFile(archivo, "utf8");
    assert.match(contenido, /\|info\|Server\|Archivo creado\n$/);
  } finally {
    await rm(directorio, { recursive: true, force: true });
  }
});
