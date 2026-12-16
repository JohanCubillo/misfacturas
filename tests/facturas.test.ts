// Pruebas del flujo completo con una Hacienda "de mentira" y una llave de prueba hecha con openssl.
// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Base } from "../src/main/db.ts";
import { Facturas, haciendaReal, type Hacienda, type Cofre } from "../src/main/facturas.ts";
import { Correo } from "../src/main/correo.ts";
import { respaldar, exportarMes } from "../src/main/respaldo.ts";

const cofre: Cofre = { cifrar: (b) => Buffer.from(b).toString("base64"), descifrar: (s) => new Uint8Array(Buffer.from(s, "base64")) };
const P12 = new Uint8Array(readFileSync(new URL("./datos/llave-prueba.p12", import.meta.url)));

function haciendaFalsa(op: { respuesta?: (clave: string) => string; caida?: () => boolean } = {}) {
  const enviados: string[] = [];
  const h: Hacienda & { enviados: string[] } = {
    enviados,
    conectar: async (_a, u, c) => { if (c !== "clave-ok") throw new Error("Hacienda no aceptó el usuario"); return { u }; },
    enviar: async (_h, c) => { if (op.caida?.()) throw new TypeError("fetch failed"); enviados.push(c.clave); return { ok: true }; },
    consultar: async (_h, clave) => {
      const e = op.respuesta?.(clave) ?? "aceptado";
      return { estado: e, respuestaXml: `<MensajeHacienda><Clave>${clave}</Clave></MensajeHacienda>`, motivo: e === "rechazado" ? "Por qué: CABYS" : null };
    },
    firmar: haciendaReal.firmar,                       // la firma es la de verdad (XAdES con la llave de prueba)
  };
  return h;
}

async function preparar(h: Hacienda) {
  const archivo = join(mkdtempSync(join(tmpdir(), "mf-")), "misfacturas.db");
  const db = await Base.abrir(archivo);
  db.poner("emisor", { tipo_id: "01", identificacion: "702690236", nombre: "JOHAN ANTONIO CUBILLO SALAZAR", nombre_comercial: "Johan Cubillo",
    actividad: "6201.0", provincia: "7", canton: "02", distrito: "05", otras_senas: "Barrio San Alberto, Cariari", correo: "johan@ejemplo.com", telefono: "60000000" });
  db.poner("hacienda", { ambiente: "pruebas", usuario_pruebas: "cpf-07-0269-0236@stag.comprobanteselectronicos.go.cr" });
  const f = new Facturas(db, cofre, h);
  f.esperaConsulta = [0, 0];
  f.guardarSecreto("clave", "pruebas", "clave-ok");
  f.guardarSecreto("p12", "pruebas", P12);
  f.guardarSecreto("pin", "pruebas", "1234");
  return { db, f, archivo };
}
const servicio = { detalle: "Desarrollo de sistema a la medida", cabys: "8314100000000", cantidad: 1, precio: 100000, iva_codigo: "08", servicio: true };

test("emite una factura: firma, envía, queda aceptada y guarda todo en el archivo", async () => {
  const h = haciendaFalsa();
  const { db, f, archivo } = await preparar(h);
  const cli = db.ejecutar("insert into clientes (tipo_id, identificacion, nombre, correo) values ('02', '3101123456', 'Empresa X S.A.', 'pagos@x.com')");
  const d = await f.emitir({ tipo: "01", cliente_id: cli, lineas: [servicio], medio: "transferencia", nota: "Proyecto diciembre" }) as Record<string, unknown>;
  assert.equal(d.estado, "aceptado");
  assert.equal(d.total, 113000);                       // 100 000 + 13 % (se escribió sin IVA)
  assert.equal(d.consecutivo, "00100001010000000001");
  assert.equal(h.enviados.length, 1);
  const x = f.xml(Number(d.id), "firmado")!.xml!;
  assert.match(x, /<ds:Signature|<Signature/);
  assert.match(x, /<TipoMedioPago>04<\/TipoMedioPago>/);    // transferencia
  assert.match(x, /<ProveedorSistemas>702690236<\/ProveedorSistemas>/);
  // segunda factura: consecutivo 2; la base del archivo se puede volver a abrir
  const d2 = await f.emitir({ tipo: "01", cliente_id: cli, lineas: [{ ...servicio, precio: 56500, con_iva: true }] }) as Record<string, unknown>;
  assert.equal(d2.consecutivo, "00100001010000000002");
  assert.equal(d2.total, 56500);
  const otra = await Base.abrir(archivo);
  assert.equal(otra.todos("select * from documentos").length, 2);
  // PDF con la nota
  const pdf = Buffer.from(f.pdf(Number(d.id))).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-1.4") && pdf.includes("Proyecto diciembre"));
});

test("sin internet queda pendiente y se envía después", async () => {
  let caida = true;
  const h = haciendaFalsa({ caida: () => caida });
  const { f } = await preparar(h);
  const d = await f.emitir({ tipo: "04", lineas: [servicio] }) as Record<string, unknown>;
  assert.equal(d.estado, "pendiente");
  caida = false;
  assert.equal(await f.procesarPendientes(), 1);
  assert.equal((f.documento(Number(d.id)) as Record<string, unknown>).estado, "aceptado");
});

test("rechazado: se reemplaza con referencia 16; nota de crédito 01 y 13", async () => {
  let rechazar = true;
  const h = haciendaFalsa({ respuesta: () => (rechazar ? "rechazado" : "aceptado") });
  const { f } = await preparar(h);
  const mala = await f.emitir({ tipo: "01", receptor: { tipo_id: "01", identificacion: "100000000", nombre: "Cliente", correo: "c@x.com" }, lineas: [servicio] }) as Record<string, unknown>;
  assert.equal(mala.estado, "rechazado");
  rechazar = false;
  const buena = await f.emitir({ tipo: "01", receptor: { tipo_id: "01", identificacion: "100000000", nombre: "Cliente" }, lineas: [servicio], reemplaza_id: Number(mala.id) }) as Record<string, unknown>;
  const xb = f.xml(Number(buena.id), "firmado")!.xml!;
  assert.match(xb, /<TipoDocIR>10<\/TipoDocIR>[\s\S]*<Codigo>16<\/Codigo>/);
  await assert.rejects(f.notaCredito(Number(mala.id), "x x x"), /aceptado/);
  const nc = await f.notaCredito(Number(buena.id), "Error en el monto cobrado", true) as Record<string, unknown>;
  assert.equal(nc.tipo, "03");
  assert.match(f.xml(Number(nc.id), "firmado")!.xml!, /<Codigo>13<\/Codigo>/);
  await assert.rejects(f.notaCredito(Number(buena.id), "otra vez"), /ya tiene nota/);
  const rep = f.reporteMes(String(buena.fecha_emision).slice(0, 7));
  assert.equal(rep.comprobantes, 1);
  assert.equal(rep.notas, 1);
  assert.equal(rep.neto, 0);
});

test("falta configuración: no deja emitir", async () => {
  const { f, db } = await preparar(haciendaFalsa());
  db.poner("hacienda", { ambiente: "produccion" });
  await assert.rejects(f.emitir({ tipo: "04", lineas: [servicio] }), /Usuario de Hacienda \(produccion\)/);
});

test("correo con PDF y XML; respaldo y exportación del mes", async () => {
  const enviados: Record<string, unknown>[] = [];
  const { f, db } = await preparar(haciendaFalsa());
  const correo = new Correo(db, cofre, f, () => ({ sendMail: async (m) => { enviados.push(m); return {}; } }));
  db.poner("correo", { servidor: "smtp.gmail.com", puerto: 465, usuario: "johan@gmail.com", automatico: true });
  correo.guardarClave("abcd efgh ijkl mnop");
  const f2 = new Facturas(db, cofre, haciendaFalsa(), (id) => correo.alAceptar(id));
  f2.esperaConsulta = [0];
  const d = await f2.emitir({ tipo: "01", receptor: { tipo_id: "01", identificacion: "100000000", nombre: "Cliente", correo: "cliente@x.com" }, lineas: [servicio] }) as Record<string, unknown>;
  assert.equal(enviados.length, 1);
  const m = enviados[0] as { to: string; subject: string; attachments: { filename: string }[] };
  assert.equal(m.to, "cliente@x.com");
  assert.match(m.subject, /^\[PRUEBAS\] Factura electrónica/);
  assert.deepEqual(m.attachments.map((a) => a.filename.split(".").pop()), ["pdf", "xml", "xml"]);
  assert.equal((f2.documento(Number(d.id)) as Record<string, unknown>).correo_estado, "enviado");
  const dir = mkdtempSync(join(tmpdir(), "resp-"));
  const r = respaldar(db, dir);
  assert.ok(readdirSync(dir).some((x) => /^misfacturas-\d{4}-\d{2}-\d{2}\.db$/.test(x)), r.archivo);
  const ex = exportarMes(f2, db, String(d.fecha_emision).slice(0, 7), dir);
  assert.equal(ex.cantidad, 1);
  assert.equal(readdirSync(ex.carpeta).length, 3);
});
