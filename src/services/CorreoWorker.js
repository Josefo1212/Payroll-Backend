import { db } from "../database/Database.js";
import { queries as payrollQueries } from "../bo/Payroll/loader.js";
import { datosSegurosDeError } from "../errors/logError.js";
import { INTERVALO_BUCLE_MS, retardo } from "./CorreoEnvioService.js";
import { correoService, sanearError } from "./CorreoService.js";
import { cuerpoHtml } from "./NotificacionService.js";
import { reciboPdfService } from "./ReciboPdfService.js";

// SKIP LOCKED permite que dos instancias (o el worker y `procesarAhora`)
// reclamen lotes distintos sin enviar el mismo correo dos veces.
export const SQL_RECLAMAR = `
  UPDATE notificacion_correo n
     SET estado = 'ENVIANDO',
         intentos = intentos + 1
   WHERE n.id IN (
     SELECT c.id
       FROM notificacion_correo c
      WHERE c.estado = 'PENDIENTE'
        AND (c.proximo_intento IS NULL OR c.proximo_intento <= now())
        AND ($2::uuid IS NULL OR c.periodo_id = $2)
        AND ($3::uuid[] IS NULL OR c.id = ANY($3::uuid[]))
      ORDER BY c.creado_en
      LIMIT $1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING n.*
`;

export const SQL_RECUPERAR = `
  UPDATE notificacion_correo
     SET estado = 'PENDIENTE',
         proximo_intento = NULL,
         ultimo_error = NULL
   WHERE estado = 'ENVIANDO'
     AND enviado_en IS NULL
     AND creado_en < now() - interval '5 minutes'
`;

// `estado` es un enum: sin el cast PostgreSQL deduce `text` para $2 y falla
// con 42P08 al compararlo con el valor del CASE.
export const SQL_MARCAR = `
  UPDATE notificacion_correo
     SET estado = $2::estado_notificacion,
         proveedor = $3,
         ultimo_error = $4,
         enviado_en = CASE WHEN $2::estado_notificacion = 'ENVIADO' THEN now() ELSE NULL END,
         proximo_intento = $5
   WHERE id = $1
`;

export const SQL_CONTAR = `
  SELECT estado, count(*)::int AS total
    FROM notificacion_correo
   WHERE ($1::uuid IS NULL OR periodo_id = $1)
   GROUP BY estado
`;

const nombreAdjuntoPeriodo = (periodo) => {
  const etiqueta = String(periodo?.descripcion || periodo?.fecha_inicio || "periodo")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `recibo-${etiqueta || "periodo"}.pdf`;
};

const contar = (filas) =>
  filas.reduce(
    (totales, fila) => ({ ...totales, [fila.estado]: Number(fila.total) }),
    { PENDIENTE: 0, ENVIANDO: 0, ENVIADO: 0, FALLIDO: 0 },
  );

class CorreoWorker {
  #db;
  #servicio;
  #temporizador = null;
  #activo = false;
  #procesando = false;

  constructor({ baseDatos = db, servicio = correoService } = {}) {
    this.#db = baseDatos;
    this.#servicio = servicio;
  }

  iniciar = () => {
    if (this.#activo) {
      return;
    }
    this.#activo = true;
    this.#servicio.marcarWorker(true);
    void this.#pasadaSegura();
    this.#temporizador = setInterval(
      () => void this.#pasadaSegura(),
      this.#servicio.config.intervaloMs || INTERVALO_BUCLE_MS,
    );
    this.#temporizador.unref?.();
  };

  detener = () => {
    this.#activo = false;
    this.#servicio.marcarWorker(false);
    if (this.#temporizador) {
      clearInterval(this.#temporizador);
      this.#temporizador = null;
    }
  };

  #pasadaSegura = async () => {
    try {
      await this.procesarAhora();
    } catch (error) {
      console.error("Falló una pasada del worker de correos:", datosSegurosDeError(error));
    }
  };

  #contarPendientes = async (periodoId) => {
    const { rows } = await this.#db.query(SQL_CONTAR, [periodoId ?? null]);
    return contar(rows).PENDIENTE;
  };

  #prepararAdjuntos = async (correo) => {
    if (correo.adjunto) {
      return {
        adjuntos: [
          {
            filename: correo.adjunto_nombre || "adjunto.pdf",
            content: correo.adjunto,
          },
        ],
        nota: "",
      };
    }

    if (
      correo.tipo !== "RECIBO_PAGO" ||
      !this.#servicio.config.adjuntarPdf ||
      !correo.referencia_id
    ) {
      return { adjuntos: [], nota: "" };
    }

    // El PDF se genera al enviar: guardarlo en la outbox duplicaría el
    // documento y dejaría adjuntos viejos si se corrige el recibo.
    try {
      const { rows: recibos } = await this.#db.query(payrollQueries.findReciboPorId, [
        correo.referencia_id,
      ]);
      const recibo = recibos[0];
      if (!recibo) {
        return { adjuntos: [], nota: " No se encontró el recibo para el PDF." };
      }
      const { rows: detalle } = await this.#db.query(
        payrollQueries.findDetallePorRecibo,
        [recibo.id],
      );
      const { rows: periodos } = await this.#db.query(payrollQueries.findPeriodoById, [
        recibo.periodo_id,
      ]);
      const contenido = await reciboPdfService.generar(recibo, detalle);
      return {
        adjuntos: [
          {
            filename: nombreAdjuntoPeriodo(periodos[0]),
            content: contenido,
          },
        ],
        nota: "",
      };
    } catch (error) {
      return {
        adjuntos: [],
        nota: ` PDF no adjuntado: ${sanearError(error)}.`,
      };
    }
  };

  procesarAhora = async ({ periodoId = null, ids = null } = {}) => {
    if (this.#procesando) {
      return {
        enviados: 0,
        fallidos: 0,
        pendientes: await this.#contarPendientes(periodoId),
      };
    }

    const idsValidos = Array.isArray(ids) && ids.length > 0 ? ids.slice(0, 200) : null;
    const resultado = { enviados: 0, fallidos: 0, pendientes: 0 };

    this.#procesando = true;
    try {
      if (!this.#servicio.config.configurado) {
        console.warn(`Worker de correos inactivo: ${this.#servicio.config.motivo}`);
        resultado.pendientes = await this.#contarPendientes(periodoId);
        return resultado;
      }

      await this.#db.query(SQL_RECUPERAR);
      const { rows: lote } = await this.#db.query(SQL_RECLAMAR, [
        this.#servicio.config.lote,
        periodoId,
        idsValidos,
      ]);

      for (const correo of lote) {
        const { adjuntos, nota } = await this.#prepararAdjuntos(correo);
        let estado = "PENDIENTE";
        // Si el PDF falla, se envía sin adjunto y se deja constancia aunque
        // el correo se entregue: el usuario debe saber que no hay recibo.
        let ultimoError = nota ? nota.trim() : null;
        let proximoIntento = null;

        try {
          await this.#servicio.enviar({
            destinatario: correo.destinatario,
            asunto: correo.asunto,
            texto: correo.cuerpo,
            html: cuerpoHtml(correo.cuerpo, correo.asunto),
            adjuntos,
          });
          estado = "ENVIADO";
          resultado.enviados += 1;
        } catch (error) {
          const intentos = Number(correo.intentos);
          estado =
            intentos >= this.#servicio.config.maxIntentos ? "FALLIDO" : "PENDIENTE";
          ultimoError = `${sanearError(error)}.${nota}`.trim().slice(0, 500);
          if (estado === "PENDIENTE") {
            proximoIntento = new Date(Date.now() + retardo(intentos));
          }
          resultado.fallidos += 1;
          console.error(`Correo ${correo.id} no enviado: ${ultimoError}`);
        }

        await this.#db.query(SQL_MARCAR, [
          correo.id,
          estado,
          this.#servicio.config.proveedor,
          ultimoError,
          proximoIntento,
        ]);
      }

      resultado.pendientes = await this.#contarPendientes(periodoId);
      return resultado;
    } finally {
      this.#procesando = false;
    }
  };
}

export const correoWorker = new CorreoWorker();
export { CorreoWorker };
