import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inspect } from "node:util";
import { fileURLToPath } from "node:url";

// La ruta predeterminada siempre apunta a la raíz del proyecto, no al cwd.
const DIRECTORIO_PROYECTO = fileURLToPath(new URL("../../", import.meta.url));
const ARCHIVO_POR_DEFECTO = resolve(DIRECTORIO_PROYECTO, "Logs", "SystemLogs.txt");
const NIVELES = new Set(["INFO", "WARN", "ERROR"]);
const FORMATEADOR_FECHA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Caracas",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hourCycle: "h23",
});

// Copia de las funciones originales: el puente de consola las sustituye después
// y, si el archivo falla, no queremos que el aviso vuelva a entrar por el puente.
const consolaSinEnvolver = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

// Un registro ocupa una sola línea con cuatro campos: fecha, nivel, módulo y
// mensaje/detalle. El separador es |, así que un | interno se escapa como \|.
const campo = (valor) =>
  String(valor ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n|\r/g, " ")
    .replace(/\|/g, "\\|");

const fechaHoraLocal = (fecha) => {
  const partes = Object.fromEntries(
    FORMATEADOR_FECHA.formatToParts(fecha)
      .filter(({ type }) => type !== "literal")
      .map(({ type, value }) => [type, value]),
  );
  return `${partes.year}-${partes.month}-${partes.day} ${partes.hour}:${partes.minute}:${partes.second}.${partes.fractionalSecond}`;
};

const textoDetalle = (detalle) => {
  if (detalle instanceof Error) {
    return `${detalle.name}: ${detalle.message}`;
  }
  if (typeof detalle === "string") {
    return detalle;
  }
  if (detalle === null || detalle === undefined) {
    return "";
  }
  return inspect(detalle, { breakLength: Infinity, depth: 4 });
};

class Logger {
  #archivo;
  #reloj;
  #consola;
  #directorioListo = false;
  #cola = Promise.resolve();

  constructor({
    archivo = process.env.LOG_FILE || ARCHIVO_POR_DEFECTO,
    reloj = () => new Date(),
    consola = consolaSinEnvolver,
  } = {}) {
    this.#archivo = resolve(DIRECTORIO_PROYECTO, archivo);
    this.#reloj = reloj;
    this.#consola = consola;
  }

  get archivo() {
    return this.#archivo;
  }

  registrar = (nivel, modulo, mensaje, detalle = null) => {
    const nivelNormalizado = String(nivel).toUpperCase();
    if (!NIVELES.has(nivelNormalizado)) {
      throw new Error(`Nivel de log no válido: ${nivel}`);
    }

    const fechaHora = fechaHoraLocal(this.#reloj());
    const detalleTexto = textoDetalle(detalle);
    const mensajeCompleto = detalleTexto
      ? mensaje
        ? `${mensaje}: ${detalleTexto}`
        : detalleTexto
      : mensaje;
    const linea = [
      fechaHora,
      nivelNormalizado.toLowerCase(),
      modulo,
      mensajeCompleto,
    ].map(campo).join("|") + "\n";

    // Serializar las escrituras evita que dos logs concurrentes se mezclen.
    // Un fallo del archivo no puede tumbar la petición que se está atendiendo:
    // se avisa por consola y se sigue con la escritura siguiente.
    this.#cola = this.#cola
      .then(() => this.#escribir(linea))
      .catch((error) => {
        this.#consola.error(`No se pudo escribir en ${this.#archivo}:`, error);
      });

    return this.#cola;
  };

  info = (modulo, mensaje, detalle = null) =>
    this.registrar("INFO", modulo, mensaje, detalle);

  warn = (modulo, mensaje, detalle = null) =>
    this.registrar("WARN", modulo, mensaje, detalle);

  error = (modulo, mensaje, detalle = null) =>
    this.registrar("ERROR", modulo, mensaje, detalle);

  // Útil en pruebas y al cerrar el proceso: espera a que se vacíe la cola.
  vaciar = () => this.#cola;

  #escribir = async (linea) => {
    if (!this.#directorioListo) {
      await mkdir(dirname(this.#archivo), { recursive: true });
      this.#directorioListo = true;
    }
    await appendFile(this.#archivo, linea, "utf8");
  };
}

export { Logger, NIVELES };
export const logger = new Logger();
