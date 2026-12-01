import { queries } from "./loader.js";
import { BusinessError } from "../../errors/BusinessError.js";
import { payrollCalculator } from "../../services/PayrollCalculator.js";
import { personaIdDeSesion } from "./_scope.js";

const FECHA_VALIDA = /^\d{4}-\d{2}-\d{2}$/;

const formatearFecha = (fecha) => fecha.toISOString().slice(0, 10);

export class Loan {
  #db;

  #req;

  constructor(db, req) {
    this.#db = db;
    this.#req = req;
  }

  #validarFecha = (fecha, campo) => {
    if (typeof fecha !== "string" || !FECHA_VALIDA.test(fecha)) {
      throw new BusinessError(`${campo} debe tener formato YYYY-MM-DD.`, 400);
    }
  };

  #vencimiento = (fechaOtorgamiento, frecuencia, numeroCuota) => {
    const base = new Date(`${fechaOtorgamiento}T00:00:00Z`);
    if (frecuencia === "SEMANAL") {
      base.setUTCDate(base.getUTCDate() + 7 * numeroCuota);
    } else if (frecuencia === "QUINCENAL") {
      base.setUTCDate(base.getUTCDate() + 15 * numeroCuota);
    } else if (frecuencia === "MENSUAL") {
      base.setUTCMonth(base.getUTCMonth() + numeroCuota);
    } else {
      throw new BusinessError(`Frecuencia de pago desconocida: ${frecuencia}.`, 400);
    }
    return formatearFecha(base);
  };

  async crear(personaId, fechaOtorgamiento, montoTotal, nroCuotas, tasaInteres = 0) {
    const usuarioId = this.#req?.session?.userID;
    if (!usuarioId) {
      throw new BusinessError("Debes iniciar sesión.", 401);
    }
    if (typeof personaId !== "string" || personaId.trim() === "") {
      throw new BusinessError("persona_id es obligatorio.", 400);
    }
    this.#validarFecha(fechaOtorgamiento, "fecha_otorgamiento");

    const monto = Number(montoTotal);
    if (!Number.isFinite(monto) || monto <= 0) {
      throw new BusinessError("monto_total debe ser un número mayor que cero.", 400);
    }

    const cuotas = Number(nroCuotas);
    if (!Number.isInteger(cuotas) || cuotas <= 0 || cuotas > 120) {
      throw new BusinessError("nro_cuotas debe ser un entero entre 1 y 120.", 400);
    }

    const tasa = Number(tasaInteres ?? 0);
    if (!Number.isFinite(tasa) || tasa < 0 || tasa > 1) {
      throw new BusinessError("tasa_interes se expresa como fracción (0.10 = 10%).", 400);
    }

    const { rows: contratos } = await this.#db.query(
      queries.findContratoVigentePorPersona,
      [personaId],
    );
    const contrato = contratos[0];
    if (!contrato) {
      throw new BusinessError("La persona no tiene un contrato vigente.", 404);
    }

    const { cuotas: distribucion } = payrollCalculator.armarCuotas(monto, tasa, cuotas);
    const cuotaPeriodica = distribucion[0].montoCuota;

    return this.#db.transaction(async (cliente) => {
      const { rows: prestamos } = await cliente.query(queries.insertPrestamo, [
        personaId,
        fechaOtorgamiento,
        monto.toFixed(2),
        cuotas,
        cuotaPeriodica,
        tasa.toFixed(4),
        null,
      ]);
      const prestamo = prestamos[0];

      const detalleCuotas = [];
      for (const cuota of distribucion) {
        const vencimiento = this.#vencimiento(
          fechaOtorgamiento,
          contrato.frecuencia_pago,
          cuota.nroCuota,
        );
        const { rows } = await cliente.query(queries.insertCuotaPrestamo, [
          prestamo.id,
          cuota.nroCuota,
          vencimiento,
          cuota.montoCapital,
          cuota.montoInteres,
          cuota.montoCuota,
        ]);
        detalleCuotas.push({ ...cuota, id: rows[0].id, fechaVencimiento: vencimiento });
      }

      return { prestamo, cuotas: detalleCuotas };
    });
  }

  async listar(personaId) {
    if (typeof personaId !== "string" || personaId.trim() === "") {
      throw new BusinessError("persona_id es obligatorio.", 400);
    }

    const { rows } = await this.#db.query(queries.findPrestamosPorPersona, [personaId]);
    return rows;
  }

  async saldos(prestamoId) {
    if (typeof prestamoId !== "string" || prestamoId.trim() === "") {
      throw new BusinessError("prestamo_id es obligatorio.", 400);
    }

    const { rows: prestamos } = await this.#db.query(queries.findPrestamoById, [prestamoId]);
    if (!prestamos[0]) {
      throw new BusinessError("El préstamo no existe.", 404);
    }

    const { rows } = await this.#db.query(queries.saldoPrestamo, [prestamoId]);
    return {
      prestamoId,
      cuotasPendientes: Number(rows[0].cuotas_pendientes),
      saldoPendiente: rows[0].saldo_pendiente,
    };
  }

  async anular(prestamoId) {
    if (typeof prestamoId !== "string" || prestamoId.trim() === "") {
      throw new BusinessError("prestamo_id es obligatorio.", 400);
    }

    const { rows: prestamos } = await this.#db.query(queries.findPrestamoById, [prestamoId]);
    const prestamo = prestamos[0];
    if (!prestamo) {
      throw new BusinessError("El préstamo no existe.", 404);
    }
    if (!["SOLICITADO", "ACTIVO"].includes(prestamo.estado)) {
      throw new BusinessError("Solo se pueden anular préstamos solicitados o activos.", 409);
    }

    const { rows: descontadas } = await this.#db.query(
      queries.contarCuotasDescontadas,
      [prestamoId],
    );
    if (Number(descontadas[0].descontadas) > 0) {
      throw new BusinessError("No se puede anular un préstamo con cuotas ya descontadas.", 409);
    }

    const { rows } = await this.#db.query(queries.anularPrestamo, [prestamoId]);
    return rows[0];
  }

  async aprobar(prestamoId) {
    return this.#gestionar(prestamoId, queries.aprobarPrestamo, {
      requiereContratoVigente: true,
      bloqueaPropio: true,
    });
  }

  async rechazar(prestamoId) {
    return this.#gestionar(prestamoId, queries.rechazarPrestamo, {
      requiereContratoVigente: false,
      bloqueaPropio: false,
    });
  }

  #gestionar = async (prestamoId, consulta, { requiereContratoVigente, bloqueaPropio }) => {
    const usuarioId = this.#req?.session?.userID;
    if (!usuarioId) {
      throw new BusinessError("Debes iniciar sesión.", 401);
    }
    if (typeof prestamoId !== "string" || prestamoId.trim() === "") {
      throw new BusinessError("prestamo_id es obligatorio.", 400);
    }

    const { rows: prestamos } = await this.#db.query(queries.findPrestamoById, [prestamoId]);
    const prestamo = prestamos[0];
    if (!prestamo) {
      throw new BusinessError("El préstamo no existe.", 404);
    }
    if (prestamo.estado !== "SOLICITADO") {
      throw new BusinessError("El préstamo no existe o ya fue gestionado.", 409);
    }

    if (requiereContratoVigente) {
      const { rows: contratos } = await this.#db.query(
        queries.findContratoVigentePorPersona,
        [prestamo.persona_id],
      );
      if (!contratos[0]) {
        throw new BusinessError("La persona ya no tiene un contrato vigente.", 409);
      }
    }

    if (bloqueaPropio) {
      const personaSesion = await personaIdDeSesion(this.#db, this.#req);
      if (personaSesion === prestamo.persona_id) {
        throw new BusinessError("No puedes aprobar tu propio préstamo.", 403);
      }
    }

    const { rows } = await this.#db.query(consulta, [prestamoId, usuarioId]);
    if (!rows[0]) {
      throw new BusinessError("El préstamo no existe o ya fue gestionado.", 409);
    }
    return { id: rows[0].id, estado: rows[0].estado };
  };

  async misPrestamos() {
    const personaId = await personaIdDeSesion(this.#db, this.#req);
    return this.listar(personaId);
  }
}
