import { basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./Logger.js";

const METODOS = [
  ["log", "INFO"],
  ["info", "INFO"],
  ["debug", "INFO"],
  ["warn", "WARN"],
  ["error", "ERROR"],
];

const DIRECTORIO_FUENTE = resolve("src");
let estado = null;

const rutaDeLinea = (linea) => {
  const coincidencia = linea.match(/\(?((?:file:\/\/)?[^\s()]+):\d+:\d+\)?$/);
  if (!coincidencia) return null;

  const destino = coincidencia[1];
  return destino.startsWith("file://") ? fileURLToPath(destino) : destino;
};

// El módulo es el archivo que llamó a consola, no el puente ni el logger.
const moduloDesdeStack = () => {
  const lineas = new Error().stack?.split("\n") ?? [];
  for (const linea of lineas.slice(1)) {
    const ruta = rutaDeLinea(linea);
    if (!ruta || ruta.startsWith("node:")) continue;
    if (/ConsoleBridge\.js$/.test(ruta) || /Logger\.js$/.test(ruta)) continue;

    const modulo = relative(DIRECTORIO_FUENTE, ruta).replaceAll("\\", "/");
    return modulo.startsWith("..") ? basename(ruta) : modulo;
  }
  return "Servidor";
};

const instalarPuenteConsola = ({ registro = logger, consola = console } = {}) => {
  if (estado?.consola === consola) return estado;
  restaurarPuenteConsola();

  const originales = new Map(
    METODOS.map(([metodo]) => [metodo, consola[metodo]]),
  );

  for (const [metodo, nivel] of METODOS) {
    const original = originales.get(metodo);
    if (typeof original !== "function") continue;

    consola[metodo] = (...argumentos) => {
      original.apply(consola, argumentos);
      const [primero, ...resto] = argumentos;
      const mensaje = typeof primero === "string" ? primero : "";
      const esAvisoDeNode =
        metodo === "error" && /^\(node:\d+\) Warning:/.test(mensaje);
      const detalle =
        typeof primero === "string"
          ? resto.length === 0
            ? null
            : resto.length === 1
              ? resto[0]
              : resto
          : argumentos.length === 0
            ? null
            : argumentos;

      void registro.registrar(
        esAvisoDeNode ? "WARN" : nivel,
        moduloDesdeStack(),
        mensaje,
        detalle,
      );
    };
  }

  estado = { consola, originales };
  return estado;
};

const restaurarPuenteConsola = () => {
  if (!estado) return;
  for (const [metodo, original] of estado.originales) {
    estado.consola[metodo] = original;
  }
  estado = null;
};

// Se instala al importar para que el primer log del arranque ya quede guardado.
instalarPuenteConsola();

export { instalarPuenteConsola, restaurarPuenteConsola, moduloDesdeStack };
