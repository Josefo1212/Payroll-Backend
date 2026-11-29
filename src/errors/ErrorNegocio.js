class ErrorNegocio extends Error {
  constructor(mensaje, status = 400, detalles = null) {
    super(mensaje);
    this.name = "ErrorNegocio";
    this.status = status;
    // Detalles estructurados para el front (p. ej. qué campos del registro
    // están ocupados). Se omiten cuando no hay, para no cambiar la forma de
    // las respuestas existentes.
    this.detalles = detalles;
  }
}

export { ErrorNegocio };
