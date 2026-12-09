import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { envSchema } from "@/lib/env";

/**
 * Ruta C — deploy/hostinger/docker-compose.yml se usa SIN el repo: pegado en
 * el Docker Manager de Hostinger o leído de su URL raw. Estos guardarraíles
 * cuidan que siga bastándose solo y que acompañe a cada versión.
 */

const RAIZ = path.resolve(import.meta.dirname, "..", "..");
const leer = (nombre: string) =>
  readFileSync(path.join(RAIZ, nombre), "utf8").replace(/\r\n?/g, "\n");
const pkg = JSON.parse(leer("package.json")) as { version: string };
const compose = leer("deploy/hostinger/docker-compose.yml");
const codigo = compose
  .split("\n")
  .filter((linea) => !/^\s*#/.test(linea))
  .join("\n");

const OBLIGATORIAS = Object.entries(envSchema.shape)
  .filter(([, tipo]) => !tipo.isOptional())
  .map(([clave]) => clave);

describe("compose de Hostinger: autocontenido", () => {
  it("fija la imagen del CRM a la versión de package.json", () => {
    expect(codigo).toContain(`image: ghcr.io/kevinrivm/vocero-crm:${pkg.version}\n`);
    expect(codigo).toMatch(/image: ghcr\.io\/kevinrivm\/nea-agent:\d+\.\d+\.\d+\n/);
  });

  it("no construye ni monta archivos del repo", () => {
    expect(codigo).not.toMatch(/^\s*build:/m);
    expect(codigo).not.toMatch(/^\s*-\s*\.{1,2}\//m);
    expect(codigo).not.toMatch(/Caddyfile/);
  });

  it("DOMAIN es la única variable obligatoria", () => {
    const requeridas = [...codigo.matchAll(/\$\{(\w+):\?/g)].map((m) => m[1]);
    expect(new Set(requeridas)).toEqual(new Set(["DOMAIN"]));
    expect(codigo).toContain("APP_BASE_URL: https://${DOMAIN}");
  });

  it("cada variable obligatoria del arranque llega a la app", () => {
    for (const clave of OBLIGATORIAS) {
      expect(codigo, clave).toMatch(new RegExp(`\\b${clave}\\b`));
    }
  });

  it("los secretos se generan una vez y no se regeneran", () => {
    expect(codigo).toMatch(/if \[ -s \/secrets\/env \] && \[ -s \/secrets\/postgres_password \]/);
    expect(codigo).toContain("POSTGRES_PASSWORD_FILE: /secrets/postgres_password");
    expect(codigo).toContain("condition: service_completed_successfully");
    // Lo que debe expandir el shell del contenedor va con $$: con un solo $
    // Compose lo sustituye al leer el archivo (y lo deja vacío).
    const scripts = codigo.match(/- \|\n(?:\s{8}.*\n|\s*\n)+/g) ?? [];
    expect(scripts.length).toBe(3);
    for (const s of scripts) {
      expect(s).not.toMatch(/(?<!\$)\$(?!\$)[{(\w]/);
    }
  });
});

describe("la documentación lleva a la Ruta C", () => {
  const RAW =
    "https://raw.githubusercontent.com/kevinrivm/vocero-crm/main/deploy/hostinger/docker-compose.yml";

  it("INSTALL-IA.md tiene la Ruta C con la URL raw", () => {
    const guia = leer("INSTALL-IA.md");
    expect(guia).toMatch(/^## Ruta C/m);
    expect(guia).toContain(RAW);
    expect(guia).toContain("VPS_createNewProjectV1");
  });

  it("el README apunta a la Ruta C al principio", () => {
    const inicio = leer("README.md").split("\n").slice(0, 12).join("\n");
    expect(inicio).toMatch(/Ruta C/);
  });
});
