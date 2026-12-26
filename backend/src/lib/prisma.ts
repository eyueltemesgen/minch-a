import { PrismaClient } from "@prisma/client";

const FALLBACK_DATABASE_URL =
  "postgresql://minch:minch@localhost:5432/minch?schema=public";

const globalForPrisma = globalThis as unknown as { minchPrisma?: PrismaClient };

export const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());

export const prisma =
  globalForPrisma.minchPrisma ??
  new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL?.trim() || FALLBACK_DATABASE_URL,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.minchPrisma = prisma;
}
