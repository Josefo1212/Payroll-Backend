import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Cargo } from "../src/bo/Payroll/Cargo.js";
import { queries } from "../src/bo/Payroll/loader.js";

const fila = (cargo) => ({
  id: cargo.id,
  nombre: cargo.nombre,
  descripcion: cargo.descripcion ?? null,
  valor_hora_base: cargo.valor_hora_base ?? null,
  activo: cargo.activo,
  contratos: cargo.contratos ?? 0,
  contratos_activos: cargo.contratos_activos ?? 0,
});

const crearEstado = () => ({
  cargos: [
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
        const rows = estado.cargos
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
        const cargo = estado.cargos.find((c) => c.id === params[0]);
        return { rows: cargo ? [fila(cargo)] : [], rowCount: cargo ? 1 : 0 };
      }

      if (
        texto === queries.findCargoByNombre ||
        texto === queries.findCargoByNombreExcepto
      ) {
        const buscado = String(params[0]).toLowerCase();
        const rows = estado.cargos.filter(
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
        const cargo = {
          id: estado.insertar++,
          nombre: params[0],
          descripcion: params[1],
          valor_hora_base: params[2],
          activo: true,
          contratos: 0,
          contratos_activos: 0,
        };
        estado.cargos.push(cargo);
        return { rows: [fila(cargo)], rowCount: 1 };
      }

      if (texto === queries.updateCargo) {
        const cargo = estado.cargos.find((c) => c.id === params[3]);
        Object.assign(cargo, {
          nombre: params[0],
          descripcion: params[1],
          valor_hora_base: params[2],
        });
        return { rows: [fila(cargo)], rowCount: 1 };
      }

      if (texto === queries.updateCargoActivo) {
        const cargo = estado.cargos.find((c) => c.id === params[1]);
        cargo.activo = params[0];
        return { rows: [fila(cargo)], rowCount: 1 };
      }

      // Consultas heredadas de la tarifa por hora.
      if (texto === queries.findAllCargosTarifa) {
        const rows = estado.cargos.filter((c) => c.activo).map(fila);
        return { rows, rowCount: rows.length };
      }
      if (texto === queries.findCargoById) {
        const cargo = estado.cargos.find((c) => c.id === params[0]);
        return { rows: cargo ? [fila(cargo)] : [], rowCount: cargo ? 1 : 0 };
      }
      if (texto === queries.updateCargoValorHora) {
        const cargo = estado.cargos.find((c) => c.id === params[1]);
        cargo.valor_hora_base = params[0];
        return { rows: [{ id: cargo.id, nombre: cargo.nombre, valor_hora_base: cargo.valor_hora_base }], rowCount: 1 };
      }

      throw new Error(`Consulta no simulada: ${texto}`);
    },
  };
  return db;
}

let estado;
let cargo;

beforeEach(() => {
  estado = crearEstado();
  cargo = new Cargo(crearDb(estado));
});

test("listarCargosAdmin incluye inactivos y el uso en contratos", async () => {
  const cargos = await cargo.listarCargosAdmin();

  assert.equal(cargos.length, 3);
  assert.deepEqual(
    cargos.map((c) => c.nombre),
    ["Contador", "Gerente", "Viejo"],
  );
  assert.equal(cargos.find((c) => c.nombre === "Viejo").activo, false);
  assert.equal(cargos.find((c) => c.nombre === "Gerente").contratosActivos, 1);
});

test("crearCargo guarda texto recortado y tarifa con dos decimales", async () => {
  const creado = await cargo.crearCargo(
    "  Auditor  ",
    "  Revisión de nómina  ",
    "12.5",
  );

  assert.equal(creado.nombre, "Auditor");
  assert.equal(creado.descripcion, "Revisión de nómina");
  assert.equal(creado.valor_hora_base, "12.50");
  assert.equal(creado.activo, true);
  assert.equal(estado.cargos.length, 4);
});

test("crearCargo acepta descripción y tarifa vacías", async () => {
  const creado = await cargo.crearCargo("Practicante", "   ", null);

  assert.equal(creado.descripcion, null);
  assert.equal(creado.valor_hora_base, null);
});

test("crearCargo rechaza nombre ausente, descripción larga y tarifa inválida", async () => {
  await assert.rejects(() => cargo.crearCargo("   ", null, null), {
    message: "El campo nombre es obligatorio.",
    status: 400,
  });
  await assert.rejects(() => cargo.crearCargo("Largo", "x".repeat(201), null), {
    status: 400,
  });
  await assert.rejects(() => cargo.crearCargo("Negativo", null, -1), {
    status: 400,
  });
  await assert.rejects(() => cargo.crearCargo("Exceso", null, "no-numero"), {
    status: 400,
  });
  assert.equal(estado.cargos.length, 3);
});

test("crearCargo responde 409 si el nombre ya existe (consulta o UNIQUE)", async () => {
  await assert.rejects(() => cargo.crearCargo("gerente", null, null), {
    message: "Ya existe un cargo con ese nombre.",
    status: 409,
  });

  const otro = new Cargo(crearDb(estado, { fallarInsertarCon: "23505" }));
  await assert.rejects(() => otro.crearCargo("Nuevo", null, null), {
    message: "Ya existe un cargo con ese nombre.",
    status: 409,
  });
});

test("editarCargo cambia nombre, descripción y tarifa sin tocar el estado", async () => {
  const editado = await cargo.editarCargo(2, "Contador Senior", "Nómina", "20");

  assert.equal(editado.nombre, "Contador Senior");
  assert.equal(editado.descripcion, "Nómina");
  assert.equal(editado.valor_hora_base, "20.00");
  assert.equal(editado.activo, true);
});

test("editarCargo responde 404 si no existe y 409 si el nombre es de otro", async () => {
  await assert.rejects(() => cargo.editarCargo(99, "Otro", null, null), {
    message: "El cargo no existe.",
    status: 404,
  });
  await assert.rejects(() => cargo.editarCargo(2, "GERENTE", null, null), {
    message: "Ya existe un cargo con ese nombre.",
    status: 409,
  });
});

test("cambiarEstadoCargo desactiva, reactiva y es idempotente", async () => {
  const desactivado = await cargo.cambiarEstadoCargo(1, false);
  assert.equal(desactivado.activo, false);
  assert.equal(desactivado.cambio, true);

  const repetido = await cargo.cambiarEstadoCargo(1, false);
  assert.equal(repetido.cambio, false);

  const reactivado = await cargo.cambiarEstadoCargo(1, true);
  assert.equal(reactivado.activo, true);
  assert.equal(reactivado.cambio, true);
});

test("cambiarEstadoCargo valida id y booleano antes de consultar", async () => {
  await assert.rejects(() => cargo.cambiarEstadoCargo("abc", false), {
    status: 400,
  });
  await assert.rejects(() => cargo.cambiarEstadoCargo(1, "false"), {
    message: "activo debe ser un booleano.",
    status: 400,
  });
});

test("los métodos de tarifa existentes siguen funcionando", async () => {
  const tarifas = await cargo.listarCargosTarifa();
  assert.equal(tarifas.length, 2);

  const actualizado = await cargo.actualizarValorHora(1, 33.5);
  assert.equal(actualizado.valor_hora_base, "33.50");
});
