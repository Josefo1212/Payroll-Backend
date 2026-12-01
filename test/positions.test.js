import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Cargo } from "../src/bo/Payroll/Cargo.js";
import { queries } from "../src/bo/Payroll/loader.js";

const fila = (position) => ({
  id: position.id,
  nombre: position.nombre,
  descripcion: position.descripcion ?? null,
  valor_hora_base: position.valor_hora_base ?? null,
  activo: position.activo,
  contratos: position.contratos ?? 0,
  contratos_activos: position.contratos_activos ?? 0,
});

const crearEstado = () => ({
  positions: [
    { id: 1, nombre: "Gerente", descripcion: "RRHH", valor_hora_base: "50.00", activo: true, contratos: 2, contratos_activos: 1 },
    { id: 2, nombre: "Contador", descripcion: null, valor_hora_base: null, activo: true, contratos: 0, contratos_activos: 0 },
    { id: 3, nombre: "Viejo", descripcion: "Inactivo", valor_hora_base: "10.00", activo: false, contratos: 4, contratos_activos: 0 },
  ],
  insertar: 4,
});

function crearDb(estado, { fallarInsertarCon } = {}) {
  const db = {
    llamadas: [],
    query: async (texto, params = []) => {
      db.llamadas.push({ texto, params });

      if (texto === queries.findAllCargosAdmin) {
        const rows = estado.positions
          .slice()
          .sort(
            (a, b) =>
              Number(b.activo) - Number(a.activo) ||
              a.nombre.localeCompare(b.nombre),
          )
          .map(fila);
        return { rows, rowCount: rows.length };
      }

      if (texto === queries.findCargoAdminById) {
        const position = estado.positions.find((c) => c.id === params[0]);
        return { rows: position ? [fila(position)] : [], rowCount: position ? 1 : 0 };
      }

      if (
        texto === queries.findCargoByNombre ||
        texto === queries.findCargoByNombreExcepto
      ) {
        const buscado = String(params[0]).toLowerCase();
        const rows = estado.positions.filter(
          (c) =>
            c.nombre.toLowerCase() === buscado &&
            (texto === queries.findCargoByNombre || c.id !== params[1]),
        );
        return { rows, rowCount: rows.length };
      }

      if (texto === queries.insertCargo) {
        if (fallarInsertarCon) {
          const error = new Error("duplicate key");
          error.code = fallarInsertarCon;
          throw error;
        }
        const position = {
          id: estado.insertar++,
          nombre: params[0],
          descripcion: params[1],
          valor_hora_base: params[2],
          activo: true,
          contratos: 0,
          contratos_activos: 0,
        };
        estado.positions.push(position);
        return { rows: [fila(position)], rowCount: 1 };
      }

      if (texto === queries.updateCargo) {
        const position = estado.positions.find((c) => c.id === params[3]);
        Object.assign(position, {
          nombre: params[0],
          descripcion: params[1],
          valor_hora_base: params[2],
        });
        return { rows: [fila(position)], rowCount: 1 };
      }

      if (texto === queries.updateCargoActivo) {
        const position = estado.positions.find((c) => c.id === params[1]);
        position.activo = params[0];
        return { rows: [fila(position)], rowCount: 1 };
      }

      // Consultas heredadas de la tarifa por hora.
      if (texto === queries.findAllCargosTarifa) {
        const rows = estado.positions.filter((c) => c.activo).map(fila);
        return { rows, rowCount: rows.length };
      }
      if (texto === queries.findCargoById) {
        const position = estado.positions.find((c) => c.id === params[0]);
        return { rows: position ? [fila(position)] : [], rowCount: position ? 1 : 0 };
      }
      if (texto === queries.updateCargoValorHora) {
        const position = estado.positions.find((c) => c.id === params[1]);
        position.valor_hora_base = params[0];
        return { rows: [{ id: position.id, nombre: position.nombre, valor_hora_base: position.valor_hora_base }], rowCount: 1 };
      }

      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };
  return db;
}

let estado;
let position;

beforeEach(() => {
  estado = crearEstado();
  position = new Cargo(crearDb(estado));
});

test("listarCargosAdmin incluye inactivos y el uso en contratos", async () => {
  const positions = await position.listarCargosAdmin();

  assert.equal(positions.length, 3);
  assert.deepEqual(
    positions.map((c) => c.nombre),
    ["Contador", "Gerente", "Viejo"],
  );
  assert.equal(positions.find((c) => c.nombre === "Viejo").activo, false);
  assert.equal(positions.find((c) => c.nombre === "Gerente").contratosActivos, 1);
});

test("crearCargo guarda texto recortado y tarifa con dos decimales", async () => {
  const creado = await position.crearCargo(
    "  Auditor  ",
    "  Revisión de nómina  ",
    "12.5",
  );

  assert.equal(creado.nombre, "Auditor");
  assert.equal(creado.descripcion, "Revisión de nómina");
  assert.equal(creado.valor_hora_base, "12.50");
  assert.equal(creado.activo, true);
  assert.equal(estado.positions.length, 4);
});

test("crearCargo acepta descripción y tarifa vacías", async () => {
  const creado = await position.crearCargo("Practicante", "   ", null);

  assert.equal(creado.descripcion, null);
  assert.equal(creado.valor_hora_base, null);
});

test("crearCargo rechaza nombre ausente, descripción larga y tarifa inválida", async () => {
  await assert.rejects(() => position.crearCargo("   ", null, null), {
    message: "El campo nombre es obligatorio.",
    status: 400,
  });
  await assert.rejects(() => position.crearCargo("Largo", "x".repeat(201), null), {
    status: 400,
  });
  await assert.rejects(() => position.crearCargo("Negativo", null, -1), {
    status: 400,
  });
  await assert.rejects(() => position.crearCargo("Exceso", null, "no-numero"), {
    status: 400,
  });
  assert.equal(estado.positions.length, 3);
});

test("crearCargo responde 409 si el nombre ya existe (consulta o UNIQUE)", async () => {
  await assert.rejects(() => position.crearCargo("gerente", null, null), {
    message: "Ya existe un position con ese nombre.",
    status: 409,
  });

  const otro = new Cargo(crearDb(estado, { fallarInsertarCon: "23505" }));
  await assert.rejects(() => otro.crearCargo("Nuevo", null, null), {
    message: "Ya existe un position con ese nombre.",
    status: 409,
  });
});

test("editarCargo cambia nombre, descripción y tarifa sin tocar el estado", async () => {
  const editado = await position.editarCargo(2, "Contador Senior", "Nómina", "20");

  assert.equal(editado.nombre, "Contador Senior");
  assert.equal(editado.descripcion, "Nómina");
  assert.equal(editado.valor_hora_base, "20.00");
  assert.equal(editado.activo, true);
});

test("editarCargo responde 404 si no existe y 409 si el nombre es de otro", async () => {
  await assert.rejects(() => position.editarCargo(99, "Otro", null, null), {
    message: "El position no existe.",
    status: 404,
  });
  await assert.rejects(() => position.editarCargo(2, "GERENTE", null, null), {
    message: "Ya existe un position con ese nombre.",
    status: 409,
  });
});

test("cambiarEstadoCargo desactiva, reactiva y es idempotente", async () => {
  const desactivado = await position.cambiarEstadoCargo(1, false);
  assert.equal(desactivado.activo, false);
  assert.equal(desactivado.cambio, true);

  const repetido = await position.cambiarEstadoCargo(1, false);
  assert.equal(repetido.cambio, false);

  const reactivado = await position.cambiarEstadoCargo(1, true);
  assert.equal(reactivado.activo, true);
  assert.equal(reactivado.cambio, true);
});

test("cambiarEstadoCargo valida id y booleano antes de consultar", async () => {
  await assert.rejects(() => position.cambiarEstadoCargo("abc", false), {
    status: 400,
  });
  await assert.rejects(() => position.cambiarEstadoCargo(1, "false"), {
    message: "activo debe ser un booleano.",
    status: 400,
  });
});

test("los métodos de tarifa existentes siguen funcionando", async () => {
  const tarifas = await position.listarCargosTarifa();
  assert.equal(tarifas.length, 2);

  const actualizado = await position.actualizarValorHora(1, 33.5);
  assert.equal(actualizado.valor_hora_base, "33.50");
});
