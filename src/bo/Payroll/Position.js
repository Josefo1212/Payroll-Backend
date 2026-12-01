import { queries } from "./loader.js";
import { BusinessError } from "../../errors/BusinessError.js";
import { textoService } from "../../services/TextService.js";

const VALOR_HORA_MAXIMO = 999_999_999.99;

export class Cargo {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async actualizarValorHora(positionId, valorHora) {
    const id = Number(positionId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BusinessError("El position debe ser un id entero positivo.", 400);
    }

    const monto = Number(valorHora);
    if (!Number.isFinite(monto) || monto < 0) {
      throw new BusinessError("El valor de la hora debe ser un número mayor o igual a cero.", 400);
    }

    const { rows } = await this.#db.query(queries.findCargoById, [id]);
    const position = rows[0];
    if (!position || !position.activo) {
      throw new BusinessError("El position no existe o está inactivo.", 404);
    }

    const { rows: actualizados } = await this.#db.query(queries.updateCargoValorHora, [
      monto.toFixed(2),
      id,
    ]);

    return actualizados[0];
  }

  async listarCargosTarifa() {
    const { rows } = await this.#db.query(queries.findAllCargosTarifa);
    return rows;
  }

  async listarCargosAdmin() {
    const { rows } = await this.#db.query(queries.findAllCargosAdmin);
    return rows.map((fila) => this.#formatearCargo(fila));
  }

  async crearCargo(nombre, descripcion, valorHoraBase) {
    const nombreLimpio = textoService.requerido(nombre, "nombre", 100);
    const descripcionLimpia = textoService.opcional(descripcion, "descripcion", 200);
    const tarifa = this.#validarValorHora(valorHoraBase);

    try {
      const duplicado = await this.#db.query(queries.findCargoByNombre, [
        nombreLimpio,
      ]);
      if (duplicado.rows.length > 0) {
        throw new BusinessError("Ya existe un position con ese nombre.", 409);
      }

      const { rows } = await this.#db.query(queries.insertCargo, [
        nombreLimpio,
        descripcionLimpia,
        tarifa,
      ]);

      return this.#formatearCargo(rows[0]);
    } catch (error) {
      if (error?.code === "23505") {
        throw new BusinessError("Ya existe un position con ese nombre.", 409);
      }
      throw error;
    }
  }

  async editarCargo(positionId, nombre, descripcion, valorHoraBase) {
    const id = this.#validarId(positionId);
    const nombreLimpio = textoService.requerido(nombre, "nombre", 100);
    const descripcionLimpia = textoService.opcional(descripcion, "descripcion", 200);
    const tarifa = this.#validarValorHora(valorHoraBase);
    await this.#exigirCargo(id);

    try {
      const duplicado = await this.#db.query(queries.findCargoByNombreExcepto, [
        nombreLimpio,
        id,
      ]);
      if (duplicado.rows.length > 0) {
        throw new BusinessError("Ya existe un position con ese nombre.", 409);
      }

      const { rows } = await this.#db.query(queries.updateCargo, [
        nombreLimpio,
        descripcionLimpia,
        tarifa,
        id,
      ]);

      return this.#formatearCargo(rows[0]);
    } catch (error) {
      if (error?.code === "23505") {
        throw new BusinessError("Ya existe un position con ese nombre.", 409);
      }
      throw error;
    }
  }

  async cambiarEstadoCargo(positionId, activo) {
    const id = this.#validarId(positionId);
    if (typeof activo !== "boolean") {
      throw new BusinessError("activo debe ser un booleano.", 400);
    }

    const position = await this.#exigirCargo(id);
    if (position.activo === activo) {
      return { ...this.#formatearCargo(position), cambio: false };
    }

    const { rows } = await this.#db.query(queries.updateCargoActivo, [activo, id]);
    return { ...this.#formatearCargo(rows[0]), cambio: true };
  }

  #formatearCargo = (fila) => ({
    id: fila.id,
    nombre: fila.nombre,
    descripcion: fila.descripcion ?? null,
    valor_hora_base: fila.valor_hora_base ?? null,
    activo: fila.activo,
    contratos: Number(fila.contratos ?? 0),
    contratosActivos: Number(fila.contratos_activos ?? 0),
  });

  #validarId = (valor) => {
    const numerico =
      typeof valor === "number" ||
      (typeof valor === "string" && valor.trim() !== "");
    const id = numerico ? Number(valor) : Number.NaN;

    if (!Number.isInteger(id) || id <= 0) {
      throw new BusinessError("positionId debe ser un id entero positivo.", 400);
    }

    return id;
  };

  #validarValorHora = (valor) => {
    if (valor === undefined || valor === null || valor === "") {
      return null;
    }

    const monto = Number(valor);
    if (!Number.isFinite(monto) || monto < 0 || monto > VALOR_HORA_MAXIMO) {
      throw new BusinessError(
        `El valor hora base debe ser un número entre 0 y ${VALOR_HORA_MAXIMO}.`,
        400,
      );
    }

    return monto.toFixed(2);
  };

  #exigirCargo = async (id) => {
    const { rows } = await this.#db.query(queries.findCargoAdminById, [id]);
    const position = rows[0];
    if (!position) {
      throw new BusinessError("El position no existe.", 404);
    }
    return position;
  };
}
