import { randomUUID } from "node:crypto";
import { queries } from "./loader.js";
import { BusinessError } from "../../errors/BusinessError.js";
import { passwordService } from "../../services/PasswordService.js";
import { tokenService } from "../../services/TokenService.js";
import {
  MAX_INTENTOS_FALLIDOS as MAX_INTENTOS,
  MINUTOS_BLOQUEO,
} from "../../config/security.js";

const COOKIE_ACCESS = "access_token";
const COOKIE_REFRESH = "refresh_token";

const RETARDO_MAX = Number(process.env.LOGIN_FAIL_DELAY_MS ?? 400);

const pausaCredenciales = async (retardoMax = RETARDO_MAX) => {
  if (!(retardoMax > 0)) {
    return;
  }
  const minimo = Math.floor(retardoMax / 2);
  const espera = minimo + Math.floor(Math.random() * (retardoMax - minimo + 1));
  await new Promise((resolve) => setTimeout(resolve, espera));
};

const MENSAJE_CREDENCIALES = "Usuario o contraseña incorrectos";

export class Session {
  #db;
  #req;

  constructor(db, req) {
    this.#db = db;
    this.#req = req;
  }

  sessionExist() {
    return Boolean(this.#req?.session?.userID);
  }

  getSession() {
    const session = this.#req?.session;
    if (!session?.userID) {
      return null;
    }

    return {
      userID: session.userID,
      userName: session.userName,
      profiles: Array.isArray(session.detallesPerfiles) ? session.detallesPerfiles : [],
      debeCambiarClave: Boolean(session.debeCambiarClave),
    };
  }

  async login(username, password) {
    if (this.sessionExist()) {
      return this.getSession();
    }

    const user = await this.#authenticate(username, password);

    await this.#resetAttemptsAndAccess(user.id);

    const { rows } = await this.#db.query(queries.findProfilesByUserId, [user.id]);
    const profiles = rows.map((fila) => ({
      id: fila.perfil_id,
      nombre: fila.nombre_perfil,
    }));

    if (profiles.length === 0) {
      console.log(`Login fallido: el user ${user.id} no tiene profiles asignados.`);
      throw new BusinessError("El user no tiene profiles asignados.", 403);
    }

    const session = await this.#createSession(user, profiles);

    await this.#emitirTokens(user, profiles);

    console.log(`Login ok: user ${user.id}.`);
    return session;
  }

  async logout() {
    const session = this.#req?.session;
    if (!session?.userID) {
      return { ok: true };
    }

    const userID = session.userID;
    await this.#db.query(queries.revokeAllUserTokens, [userID]);
    await new Promise((resolve, reject) => {
      session.destroy((error) => (error ? reject(error) : resolve()));
    });
    this.#req?.res?.clearCookie(COOKIE_ACCESS, tokenService.optionsBorradoCookie());
    this.#req?.res?.clearCookie(
      COOKIE_REFRESH,
      tokenService.optionsBorradoCookie(),
    );
    console.log(`Logout: user ${userID}.`);
    return { ok: true };
  }

  async #rechazar(password, mensaje, status, log) {
    await passwordService.verificarContraDummy(password);
    await pausaCredenciales();
    console.log(log);
    throw new BusinessError(mensaje, status);
  }

  async #authenticate(username, password) {
    if (
      typeof username !== "string" ||
      username.trim() === "" ||
      typeof password !== "string" ||
      password === ""
    ) {
      throw new BusinessError("Usuario y contraseña son obligatorios.", 400);
    }

    const { rows } = await this.#db.query(queries.findUserByUsername, [
      username.trim(),
    ]);
    const user = rows[0];

    if (!user) {
      await this.#rechazar(
        password,
        MENSAJE_CREDENCIALES,
        401,
        "Login fallido: credenciales inválidas.",
      );
    }

    if (!user.activo) {
      await this.#rechazar(
        password,
        "La cuenta está desactivada.",
        403,
        `Login denegado: user ${user.id} inactivo.`,
      );
    }

    if (user.bloqueado_hasta && new Date(user.bloqueado_hasta) > new Date()) {
      await this.#rechazar(
        password,
        "La cuenta está bloqueada temporalmente por intentos fallidos.",
        423,
        `Login denegado: user ${user.id} bloqueado.`,
      );
    }

    const coincide = await passwordService.verificar(password, user.password_hash);
    if (!coincide) {
      const { rows: intentos } = await this.#db.query(queries.registerFailedAttempt, [
        user.id,
        MINUTOS_BLOQUEO,
        MAX_INTENTOS,
      ]);
      await pausaCredenciales();
      console.log(
        `Login fallido: contraseña incorrecta para el user ${user.id} ` +
          `(intentos: ${intentos[0]?.intentos_fallidos ?? "?"}).`,
      );
      throw new BusinessError(MENSAJE_CREDENCIALES, 401);
    }

    return user;
  }

  async #resetAttemptsAndAccess(userId) {
    await this.#db.query(queries.resetAttemptsAndAccess, [userId]);
  }

  async #createSession(user, profiles) {
    await new Promise((resolve, reject) => {
      this.#req.session.regenerate((error) => (error ? reject(error) : resolve()));
    });

    this.#req.session.userID = user.id;
    this.#req.session.userName = user.nombre || user.username;
    this.#req.session.profiles = profiles.map(({ id }) => id);
    this.#req.session.detallesPerfiles = profiles;
    this.#req.session.debeCambiarClave = Boolean(user.debe_cambiar_clave);

    await new Promise((resolve, reject) => {
      this.#req.session.save((error) => (error ? reject(error) : resolve()));
    });

    return {
      userID: user.id,
      userName: this.#req.session.userName,
      profiles,
      debeCambiarClave: this.#req.session.debeCambiarClave,
    };
  }

  async #emitirTokens(user, profiles) {
    const access = await tokenService.firmarAccess({
      userID: user.id,
      userName: this.#req.session.userName,
      profiles: profiles.map(({ id }) => id),
    });

    const { valor, hash } = tokenService.generarRefresh();
    const familiaId = randomUUID();

    await this.#db.query(queries.insertRefreshToken, [
      user.id,
      familiaId,
      hash,
      tokenService.expiracionRefresh(),
      this.#req?.ip ?? null,
      this.#req?.get?.("user-agent") ?? null,
    ]);

    const res = this.#req?.res;
    if (res) {
      res.cookie(COOKIE_ACCESS, access, tokenService.optionsCookie());
      res.cookie(COOKIE_REFRESH, valor, tokenService.optionsCookie({ refresh: true }));
    }

    return { access, refresh: valor, familiaId };
  }
}

export { pausaCredenciales };
