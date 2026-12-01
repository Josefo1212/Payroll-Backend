import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { db } from "../database/Database.js";
import { queries } from "../bo/Security/loader.js";
import { ErrorNegocio } from "../errors/ErrorNegocio.js";
import {
  llaveMetodo,
  llaveOpcion,
} from "../services/PermissionKeyService.js";
import { tokenService } from "../services/TokenService.js";

const BO_DIR_POR_DEFECTO = fileURLToPath(new URL("../bo", import.meta.url)); // Directorio por defecto para los objetos de negocio.

const NOMBRE_VALIDO = /^[A-Za-z0-9]+$/; // Solo letras y números, sin espacios ni caracteres especiales.

const leerCookie = (req, nombre) => {
  if (req?.cookies?.[nombre]) {
    return req.cookies[nombre];
  }

  const crudo = req?.headers?.cookie; // Cadena cruda de cookies del encabezado HTTP.
  if (!crudo) {
    return null;
  }

  const par = crudo // Divide la cadena de cookies en pares clave-valor, elimina espacios y busca la cookie con el nombre especificado.
    .split(";")
    .map((parte) => parte.trim())
    .find((parte) => parte.startsWith(`${nombre}=`));

  return par ? decodeURIComponent(par.slice(nombre.length + 1)) : null; // Extrae el valor de la cookie decodificada.
};

const moduloFaltante = (error) => { // Extrae el nombre del módulo faltante de un error de importación.
  const coincidencia = /Cannot find module '([^']+)'/.exec(error?.message ?? "");
  return coincidencia ? coincidencia[1] : null;
};

const faltaElBo = (error, ruta) => { // Verifica si el error de importación corresponde al objeto de negocio esperado.
  const faltante = moduloFaltante(error);
  if (faltante == null) {
    return false;
  }
  return faltante === ruta || faltante === pathToFileURL(ruta).href;
};

class Security { // Clase principal de seguridad que maneja permisos y ejecución de métodos de negocio.
  PermissionMethodMap = new Map(); // Mapa de permisos de métodos, clave: llaveMetodo(subsistema, clase, metodo, perfilId), valor: true si permitido.

  PermissionOptionMap = new Map();

  ClaseCache = new Map();

  BoMap = new Map();

  constructor(conexion, { boDir = BO_DIR_POR_DEFECTO } = {}) {
    this.db = conexion;
    this.boDir = boDir;
    this.refreshBo();
  }

  refreshBo = () => { // Refresca el mapa de objetos de negocio disponibles.
    const nuevoMapa = new Map();

    let subsistemas;
    try {
      subsistemas = readdirSync(this.boDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
      subsistemas = [];
    }

    for (const subsistema of subsistemas) { // Itera sobre los subsistemas (directorios) en el directorio de objetos de negocio.
      if (!subsistema.isDirectory() || !NOMBRE_VALIDO.test(subsistema.name)) {
        continue;
      }

      let archivos; // Intenta leer los archivos dentro del subsistema, si falla (por ejemplo, si el directorio no existe), continúa con el siguiente subsistema.
      try {
        archivos = readdirSync(join(this.boDir, subsistema.name), { withFileTypes: true });
      } catch {
        continue;
      }

      for (const archivo of archivos) {
        if (!archivo.isFile() || !archivo.name.endsWith(".js")) {
          continue;
        }
        const clase = archivo.name.slice(0, -".js".length);
        if (!NOMBRE_VALIDO.test(clase)) {
          continue;
        }

        nuevoMapa.set(
          `${subsistema.name}/${clase}`,
          join(this.boDir, subsistema.name, archivo.name),
        );
      }
    }

    this.BoMap = nuevoMapa;
    this.ClaseCache = new Map();

    console.log(`Objetos de negocio descubiertos: ${nuevoMapa.size}.`);
    return nuevoMapa.size;
  };

  loadPermission = async () => {
    this.refreshBo();

    const [metodos, opciones] = await Promise.all([
      this.db.query(queries.loadPermissionMethods),
      this.db.query(queries.loadPermissionOptions),
    ]);

    const mapasMetodos = new Map();
    for (const fila of metodos.rows) {
      mapasMetodos.set(
        llaveMetodo(fila.subsistema, fila.clase, fila.metodo, fila.perfil_id),
        true,
      );
    }

    const mapasOpciones = new Map();
    for (const fila of opciones.rows) {
      mapasOpciones.set(llaveOpcion(fila.subsistema, fila.opcion, fila.perfil_id), {
        id: fila.opcion_id,
        nombre: fila.opcion,
        orden: fila.orden,
        descripcion: fila.descripcion,
        subsistema: fila.subsistema,
        perfilId: fila.perfil_id,
      });
    }

    this.PermissionMethodMap = mapasMetodos;
    this.PermissionOptionMap = mapasOpciones;

    console.log(
      `Permisos cargados: ${mapasMetodos.size} método(s) y ${mapasOpciones.size} opción(es).`,
    );
  };

  setPermissionMethod = (subsistema, clase, metodo, perfilId, permitido = true) => { // Establece o elimina un permiso de método para un perfil específico.
    const llave = llaveMetodo(subsistema, clase, metodo, perfilId);
    if (permitido) {
      this.PermissionMethodMap.set(llave, true);
    } else {
      this.PermissionMethodMap.delete(llave);
    }
  };

  setPermissionOption = (subsistema, opcion, perfilId, datos = null) => { // Establece o elimina un permiso de opción para un perfil específico. Si se proporcionan datos, se almacenan; de lo contrario, se elimina el permiso.
    const llave = llaveOpcion(subsistema, opcion, perfilId);
    if (datos) {
      this.PermissionOptionMap.set(llave, datos);
    } else {
      this.PermissionOptionMap.delete(llave);
    }
  };

  getPermissionMethod = (key) => this.PermissionMethodMap.has(key);

  getPermissionOption = (key) => this.PermissionOptionMap.get(key) ?? null;

  #hidratarDesdeAccess = async (req) => {
    const token = leerCookie(req, "access_token");
    if (!token) {
      return;
    }

    const payload = await tokenService.verificarAccess(token);
    if (!payload?.sub) {
      return;
    }

    req.session = req.session ?? {};
    req.session.userID = payload.sub;
    req.session.userName = payload.userName ?? null;
    req.session.profiles = Array.isArray(payload.perfiles) ? payload.perfiles : [];
    req.session.detallesPerfiles = [];
    req.session.origin = "access_token";
  };

  getOptionsByProfiles = (perfilIds = []) => { // Recupera las opciones de menú permitidas para los perfiles especificados, eliminando duplicados y ordenando por subsistema y orden.
    const ids = new Set(perfilIds);
    const porId = new Map();

    for (const datos of this.PermissionOptionMap.values()) {
      if (ids.has(datos.perfilId)) {
        porId.set(datos.id, datos);
      }
    }

    return [...porId.values()]
      .map(({ id, nombre, descripcion, orden, subsistema }) => ({
        id,
        nombre,
        descripcion,
        orden,
        subsistema,
      }))
      .sort(
        (a, b) =>
          a.subsistema.localeCompare(b.subsistema) || a.orden - b.orden,
      );
  };
// corazon
  executeMethod = async (jsonData, req) => {
    const { subsystem, class: clase, method, params } = jsonData ?? {};

    const esNombreValido = (valor) =>
      typeof valor === "string" && /^[A-Za-z0-9]+$/.test(valor); 

    if (
      !esNombreValido(subsystem) ||
      !esNombreValido(clase) ||
      !esNombreValido(method) ||
      !Array.isArray(params)
    ) {
      return {
        status: 400,
        body: {
          error:
            "Solicitud inválida: subsystem, class y method deben ser alfanuméricos y params un arreglo.",
        },
      };
    }
    if (req?.session?.userID) { // quien eres?
      const usuarioId = req.session.userID;
      const { rows } = await this.db.query(queries.findSessionState, [usuarioId]);
      const estado = rows[0];

      if (!estado?.activo) {
        await new Promise((resolve, reject) => {
          req.session.destroy((error) => (error ? reject(error) : resolve()));
        });
        console.warn(`401: la sesión del usuario ${usuarioId} ya no es válida.`);
        return {
          status: 401,
          body: { error: "Debes iniciar sesión." },
        };
      }
      // Actualiza la sesión con los datos más recientes del usuario.
      req.session.profiles = Array.isArray(estado.perfiles) ? estado.perfiles : [];
      req.session.detallesPerfiles = Array.isArray(estado.perfiles_detalle)
        ? estado.perfiles_detalle
        : [];
      req.session.debeCambiarClave = Boolean(estado.debe_cambiar_clave);
    } else {
      await this.#hidratarDesdeAccess(req);
    }

    const perfiles = Array.isArray(req?.session?.profiles) ? req.session.profiles : [];
    const perfilesEfectivos = perfiles;
    
    const esMetodoSesionAnonimo =
      subsystem === "Session" &&
      clase === "Session" &&
      (method === "login" || method === "logout" || method === "sessionExist" || method === "getSession") &&
      !req?.session?.userID;
    // El método getOptions del subsistema Security/Menu es público: no requiere sesión para obtener las opciones de menú.
    const esGetOptionsAnonimo =
      subsystem === "Security" &&
      clase === "Menu" &&
      method === "getOptions" &&
      !req?.session?.userID;

    // La recuperación de clave es pública: quien olvidó la contraseña no
    // tiene sesión con la que autorizar el método.
    const esRecuperacionAnonima =
      subsystem === "Session" &&
      clase === "Recovery" &&
      (method === "solicitar" ||
        method === "verificar" ||
        method === "restablecer") &&
      !req?.session?.userID;

    // El alta es pública: el visitante necesita saber si username, cédula o
    // correo están libres antes de llenar el formulario.
    const esVerificarDisponibilidadAnonima =
      subsystem === "Security" &&
      clase === "User" &&
      method === "verificarDisponibilidad" &&
      !req?.session?.userID;

    const esPermitidoConCambioClave =
      (subsystem === "Session" && clase === "Session" && method === "logout") ||
      (subsystem === "Session" && clase === "Recovery") ||
      (subsystem === "Security" &&
        clase === "User" &&
        method === "verificarDisponibilidad");

    if (req?.session?.userID && req?.session?.debeCambiarClave && !esPermitidoConCambioClave && !(subsystem === "Security" && clase === "User" && method === "cambiarClave")) {
      console.warn(
        `403: ${subsystem}/${clase}/${method} bloqueado por cambio de clave requerido.`,
      );
      return {
        status: 403,
        body: { error: "Debes cambiar tu contraseña antes de continuar." },
      };
    }
  // Verifica si el método es anónimo, si es una solicitud GET/OPTIONS anónima, si es una recuperación de contraseña anónima o si alguno de los perfiles del usuario tiene permiso para ejecutar el método.
    const autorizado =
      esMetodoSesionAnonimo ||
      esGetOptionsAnonimo ||
      esRecuperacionAnonima ||
      esVerificarDisponibilidadAnonima ||
      perfilesEfectivos.some((perfilId) =>
        this.getPermissionMethod(llaveMetodo(subsystem, clase, method, perfilId)),
      );
      
    if (!autorizado) {
      if (!req?.session?.userID) {
        console.warn(
          `401: ${subsystem}/${clase}/${method} sin sesión y sin permiso público.`,
        );
        return {
          status: 401,
          body: { error: "Debes iniciar sesión." },
        };
      }

      console.warn(
        `403: ${subsystem}/${clase}/${method} sin permiso para los perfiles [${perfiles}].`,
      );
      return {
        status: 403,
        body: { error: "No autorizado para ejecutar el método." },
      };
    }
    // Si el método es autorizado, intenta cargar la clase correspondiente desde el mapa de objetos de negocio. Si no se encuentra la clase o el método, devuelve un error 501. Si se encuentra, crea una instancia de la clase y ejecuta el método con los parámetros proporcionados, manejando cualquier error de negocio que pueda ocurrir.
    const llaveClase = `${subsystem}/${clase}`;
    let Clase = this.ClaseCache.get(llaveClase);
    
    if (!Clase) {
      const ruta = this.BoMap.get(llaveClase);
      if (!ruta) { 
        return {
          status: 501,
          body: { error: "Objeto de negocio no encontrado." },
        };
      }

      try {
        const modulo = await import(pathToFileURL(ruta).href);
        Clase = modulo[clase];
      } catch (error) {
        if (error?.code !== "ERR_MODULE_NOT_FOUND" || !faltaElBo(error, ruta)) {
          throw error;
        }
        Clase = undefined;
      }

      if (typeof Clase !== "function") {
        return {
          status: 501,
          body: { error: "Objeto de negocio no encontrado." },
        };
      }

      this.ClaseCache.set(llaveClase, Clase);
    }

    const esMetodoDeNegocio = // Verifica si el método es un método de negocio
      method !== "constructor" &&
      Object.prototype.hasOwnProperty.call(Clase.prototype, method) &&
      typeof Clase.prototype[method] === "function";

    if (!esMetodoDeNegocio) {
      return { status: 501, body: { error: "Método no encontrado." } };
    }

    const objeto = new Clase(this.db, req); // Crea una instancia de la clase de negocio, pasando la conexión a la base de datos y la solicitud como parámetros.
    try {
      const resultado = await objeto[method](...params);
      return { status: 200, body: resultado };
    } catch (error) {
      if (error instanceof ErrorNegocio) {
        return {
          status: error.status,
          body: {
            error: error.message,
            ...(error.detalles ? { detalles: error.detalles } : {}),
          },
        };
      }
      throw error;
    }
  };
}

export { Security };
export const security = new Security(db);
