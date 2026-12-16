// Para probar la pantalla en un navegador sin Electron: sirve ui/ y atiende POST /mf/<canal>
// con los mismos manejadores del programa, una base temporal y una Hacienda "de mentira".
//   node --experimental-strip-types tests/servidor-prueba.ts 8790
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { Base } from "../src/main/db.ts";
import { Facturas, haciendaReal, type Cofre, type Hacienda } from "../src/main/facturas.ts";
import { Correo } from "../src/main/correo.ts";
import { crearManejadores, atender } from "../src/main/manejadores.ts";
import { Recibidos } from "../src/main/recibidos.ts";
import { xmlProveedor } from "./proveedor.ts";

const puerto = Number(process.argv[2] || 8790);
const dir = mkdtempSync(join(tmpdir(), "mf-ui-"));
const cofre: Cofre = { cifrar: (b) => Buffer.from(b).toString("base64"), descifrar: (s) => new Uint8Array(Buffer.from(s, "base64")) };
let n = 0;
const hacienda: Hacienda = {
  conectar: async (_a, _u, c) => { if (c !== "clave-ok") throw new Error("Hacienda no aceptó el usuario o la contraseña (pruebas)."); return {}; },
  enviar: async () => ({}),
  consultar: async () => ({ estado: ++n % 4 === 0 ? "rechazado" : "aceptado", respuestaXml: "<MensajeHacienda/>", motivo: n % 4 === 0 ? "Por qué:\n• El código CABYS no existe" : null }),
  firmar: haciendaReal.firmar,
  enviarMensaje: async () => ({}),
};
const enviados: unknown[] = [];
const db = await Base.abrir(join(dir, "misfacturas.db"));
let correo: Correo;
const facturas = new Facturas(db, cofre, hacienda, (id) => correo.alAceptar(id));
facturas.esperaConsulta = [0];
correo = new Correo(db, cofre, facturas, () => ({ sendMail: async (m) => { enviados.push(m); return {}; } }));
const recibidos = new Recibidos(db, facturas);
recibidos.esperaConsulta = [0];
// tres XML "de proveedores" para el botón Subir: dos buenos y uno que no es factura
const xmls = [1, 2].map((n) => { const r = join(dir, `proveedor-${n}.xml`); writeFileSync(r, xmlProveedor({ numero: n, precio: n * 56500 }).xml); return r; });
writeFileSync(join(dir, "respuesta.xml"), "<MensajeHacienda/>"); xmls.push(join(dir, "respuesta.xml"));
const llave = new URL("./datos/llave-prueba.p12", import.meta.url).pathname;
const h = crearManejadores({
  db, facturas, correo, recibidos, version: "0.0.0-prueba", archivo: join(dir, "misfacturas.db"), temporal: dir, documentos: dir,
  escogerArchivo: async (t) => (/llave/i.test(t) ? llave : null),
  escogerArchivos: async () => xmls,
  escogerCarpeta: async () => dir, guardarComo: async (p) => p, abrir: async () => "", reiniciar: () => {},
});
h["prueba:correos"] = () => enviados.length;

const TIPOS: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://x");
  if (req.method === "POST" && url.pathname.startsWith("/mf/")) {
    let cuerpo = "";
    for await (const c of req) cuerpo += c;
    const r = await atender(h, url.pathname.slice(4), cuerpo ? JSON.parse(cuerpo) : {});
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    return;
  }
  const f = join(new URL("../ui/", import.meta.url).pathname, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  if (!existsSync(f)) { res.writeHead(404).end(); return; }
  let t = readFileSync(f, "utf8");
  if (f.endsWith(".html")) t = t.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");   // el puente de prueba usa fetch
  res.writeHead(200, { "content-type": TIPOS[extname(f)] || "text/plain" }).end(t);
}).listen(puerto, () => console.log("listo en", puerto, dir));
