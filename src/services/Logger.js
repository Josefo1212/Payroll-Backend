import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inspect } from "node:util";

const ARCHIVO_POR_DEFECTO = "Logs/SystemLogs.txt";
const NIVELES = new Set(["INFO", "WARN", "ERROR"]);

// Copia de las funciones originales: el puente de consola las sustituye después
// y, si el archivo falla, no queremos que el aviso vuelva a entrar por el puente.
const consolaSinEnvolver = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

// Un registro ocupa una sola línea para que el archivo se pueda leer y filtrar
// con herramientas de texto. Los saltos de línea del mensaje se aplanan; las
// comas se conservan porque el mensaje es el último campo.
const unaLinea = (texto) => String(texto).replace(/\r?\n|\r/g, " ");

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
    this.#archivo = resolve(archivo);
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

    const fechaHora = this.#reloj().toISOString();
    const textoMensaje = unaLinea(mensaje ?? "");
    const textoExtra = unaLinea(textoDetalle(detalle));
    const mensajeCompleto = textoExtra
      ? `${textoMensaje} | ${textoExtra}`
      : textoMensaje;
    const linea = `${fechaHora},${nivelNormalizado},${unaLinea(modulo)},${mensajeCompleto}\n`;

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
