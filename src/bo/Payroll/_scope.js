import { queries } from "./loader.js";
import { BusinessError } from "../../errors/BusinessError.js";

const PERFILES_GESTORES = new Set([
  "RRHH",
  "GerenteRRHH",
  "Administrador",
  "Superuser",
]);

export const esGestorPayroll = (req) => {
  const detalles = Array.isArray(req?.session?.detallesPerfiles)
    ? req.session.detallesPerfiles
    : [];
  return detalles.some((perfil) => PERFILES_GESTORES.has(perfil?.nombre));
};

export const esSuperuser = (req) => {
  const detalles = Array.isArray(req?.session?.detallesPerfiles)
    ? req.session.detallesPerfiles
    : [];
  return detalles.some((perfil) => perfil?.nombre === "Superuser");
};

export const userIdDeSesion = (req) => {
  const userId = req?.session?.userID;
  if (!userId) {
    throw new BusinessError("Debes iniciar sesión.", 401);
  }
  return userId;
};

export const personaIdDeSesion = async (db, req) => {
  const userId = userIdDeSesion(req);
  const { rows } = await db.query(queries.findPersonaByUsuario, [userId]);
  const personaId = rows[0]?.persona_id;
  if (!personaId) {
    throw new BusinessError("El user no tiene una persona asociada.", 403);
  }
  return personaId;
};
