// Facturas que le llegan (gastos): subir el XML, contestar a Hacienda y el reporte del mes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Base } from "../src/main/db.ts";
import { Facturas, haciendaReal, type Hacienda, type Cofre } from "../src/main/facturas.ts";
import { Recibidos, leerXmlRecibido } from "../src/main/recibidos.ts";
import { exportarMes } from "../src/main/respaldo.ts";
import { xmlProveedor } from "./proveedor.ts";

const cofre: Cofre = { cifrar: (b) => Buffer.from(b).toString("base64"), descifrar: (s) => new Uint8Array(Buffer.from(s, "base64")) };
const P12 = new Uint8Array(readFileSync(new URL("./datos/llave-prueba.p12", import.meta.url)));

function haciendaFalsa(op: { respuesta?: () => string; caida?: () => boolean } = {}) {
  const mensajes: { m: Record<string, unknown>; xml: string }[] = [], consultas: string[] = [];
  const h: Hacienda & { mensajes: typeof mensajes; consultas: string[] } = {
    mensajes, consultas,
    conectar: async () => ({}),
    enviar: async () => ({}),
    enviarMensaje: async (_h, m, xml) => { if (op.caida?.()) throw new TypeError("fetch failed"); mensajes.push({ m, xml }); return {}; },
    consultar: async (_h, clave) => { consultas.push(clave); const e = op.respuesta?.() ?? "aceptado"; return { estado: e, respuestaXml: "<MensajeHacienda/>", motivo: e === "rechazado" ? "Por qué: monto" : null }; },
    firmar: haciendaReal.firmar,
  };
  return h;
}
async function preparar(h: Hacienda) {
  const db = await Base.abrir(join(mkdtempSync(join(tmpdir(), "mf-g-")), "misfacturas.db"));
  db.poner("emisor", { tipo_id: "01", identificacion: "702690236", nombre: "JOHAN ANTONIO CUBILLO SALAZAR", actividad: "6201.0", provincia: "7", canton: "02",
    distrito: "05", otras_senas: "Cariari", correo: "johan@ejemplo.com" });
  db.poner("hacienda", { ambiente: "pruebas", usuario_pruebas: "cpf-07-0269-0236@stag.comprobanteselectronicos.go.cr" });
  const f = new Facturas(db, cofre, h);
  f.guardarSecreto("clave", "pruebas", "clave-ok"); f.guardarSecreto("p12", "pruebas", P12); f.guardarSecreto("pin", "pruebas", "1234");
  const r = new Recibidos(db, f);
  r.esperaConsulta = [0];
  return { db, f, r };
}

test("lee el XML del proveedor (clave, emisor, IVA, renglones)", () => {
  const c = xmlProveedor({ numero: 7 });
  const d = leerXmlRecibido(c.xml);
  assert.equal(d.clave, c.clave);
  assert.equal(d.tipo_doc, "01");
  assert.equal(d.emisor_id, "3101999888");
  assert.equal(d.receptor_id, "702690236");
  assert.equal(d.total, 56500);
  assert.equal(d.impuesto, 6500);
  assert.equal(d.lineas.length, 1);
  assert.throws(() => leerXmlRecibido("<MensajeHacienda/>"), /respuesta de Hacienda/);
  assert.throws(() => leerXmlRecibido("no es xml <"), /XML válido|comprobante/);
});

test("sube, acepta con IVA acreditable, envía a Hacienda y sale en el reporte", async () => {
  const h = haciendaFalsa();
  const { r, db } = await preparar(h);
  const c = xmlProveedor({ numero: 1 });
  const a = r.agregar(c.xml);
  assert.equal(a.repetido, false);
  assert.equal(r.agregar(c.xml).repetido, true);                                   // el mismo XML dos veces no se duplica
  assert.throws(() => r.agregar(xmlProveedor({ numero: 2, receptorId: "111111111" }).xml), /no viene a su nombre/);
  const id = Number(a.id);
  const v = await r.contestar(id, { mensaje: "1", condicion: "01" }) as Record<string, unknown>;
  assert.equal(v.estado, "aceptado");
  assert.equal(v.consecutivo, "00100001050000000001");                             // mensaje de aceptación = tipo 05
  assert.equal(h.mensajes.length, 1);
  assert.equal(h.mensajes[0].m.emisor && (h.mensajes[0].m.emisor as Record<string, string>).numero, "3101999888");
  assert.match(h.mensajes[0].xml, /<MensajeReceptor/);
  assert.match(h.mensajes[0].xml, /<ds:Signature|<Signature/);
  assert.equal(h.consultas[0], `${c.clave}-00100001050000000001`);                // se consulta con clave-consecutivo
  await assert.rejects(r.contestar(id, { mensaje: "3" }), /Ya se le contestó/);
  assert.throws(() => r.borrar(id), /no se puede borrar/);
  const mes = String(v.fecha_emision).slice(0, 7);
  const rep = r.reporteMes(mes);
  assert.equal(rep.cantidad, 1);
  assert.equal(rep.total, 56500);
  assert.equal(rep.iva, 6500);
  assert.equal(rep.iva_acreditable, 6500);
  // la exportación del mes lleva la carpeta Gastos
  const x = exportarMes(new Facturas(db, cofre, h), db, mes, mkdtempSync(join(tmpdir(), "mf-x-")));
  assert.equal(x.gastos, 1);
  assert.equal(readdirSync(join(x.carpeta, "Gastos")).length, 3);                  // factura, mensaje y respuesta
});

test("rechazo y sin internet: queda pendiente y se manda después; consecutivos 07 y 06", async () => {
  let caida = true;
  const h = haciendaFalsa({ caida: () => caida });
  const { r } = await preparar(h);
  const id1 = Number(r.agregar(xmlProveedor({ numero: 3 }).xml).id);
  const v1 = await r.contestar(id1, { mensaje: "3", detalle: "No se recibió el servicio" }) as Record<string, unknown>;
  assert.equal(v1.estado, "pendiente");
  assert.equal(v1.consecutivo, "00100001070000000001");                            // rechazo = tipo 07
  caida = false;
  assert.equal(await r.procesarPendientes(), 1);
  assert.equal((r.ver(id1) as Record<string, unknown>).estado, "aceptado");
  const id2 = Number(r.agregar(xmlProveedor({ numero: 4, precio: 113000 }).xml).id);
  const v2 = await r.contestar(id2, { mensaje: "2", detalle: "Solo la mitad es del negocio", condicion: "02", acreditar: 6500 }) as Record<string, unknown>;
  assert.equal(v2.consecutivo, "00100001060000000001");                            // aceptación parcial = tipo 06
  assert.equal(v2.impuesto_acreditar, 6500);
  const rep = r.reporteMes(String(v2.fecha_emision).slice(0, 7));
  assert.equal(rep.cantidad, 1);                                                    // el rechazado no cuenta como gasto
  assert.equal(rep.iva_acreditable, 6500);
});
