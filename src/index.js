// Primero: el puente captura hasta el log de arranque de este archivo.
import "./services/ConsoleBridge.js";
import app from './app.js';
import { db } from "./database/Database.js";
import { datosSegurosDeError } from "./errors/logError.js";
import { security } from "./security/Security.js";
import { emailWorker } from "./services/EmailWorker.js";

const PORT = process.env.PORT || 3000;

const startServer = async () => {
  try {
    await security.loadPermission();

  } catch (error) {
    console.error(
      "Fallo al cargar permissions. El servidor no arranca:",
      datosSegurosDeError(error),
    );
    process.exit(1);
  }

  const server = app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);

    if (process.env.NODE_ENV !== "test") {
      emailWorker.iniciar();
    }
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}. Closing server...`);
    if (process.env.NODE_ENV !== "test") {
      emailWorker.detener();
    }
    server.close(async () => {
      await db.pool.end();
      process.exit(0);
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
};

startServer();
