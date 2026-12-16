// =====================================================================
//  Facturas que le llegan (gastos): se sube el XML del proveedor y se le
//  contesta a Hacienda con el mensaje de receptor (acepta, acepta en parte
//  o rechaza), que además dice cuánto IVA se acredita.
// =====================================================================
import { createRequire } from "node:module";
import { armarMensajeReceptor, motivoRechazo } from "../motor/comprobante.ts";
import type { Base } from "./db.ts";
import type { Ambiente, Facturas } from "./facturas.ts";

const TIPOS: Record<string, string> = { FacturaElectronica: "01", NotaDebitoElectronica: "02", NotaCreditoElectronica: "03", TiqueteElectronico: "04",
  FacturaElectronicaCompra: "08", FacturaElectronicaExportacion: "09" };
type Nodo = { localName?: string; nodeName: string; childNodes: ArrayLike<Nodo>; nodeType: number; textContent: string | null };
const dec = new TextDecoder();
const corto = (e: unknown) => String((e as Error)?.message || e).replace(/\s+/g, " ").slice(0, 300);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hijos(n: Nodo | undefined): Nodo[] { return n ? Array.from(n.childNodes).filter((c) => c.nodeType === 1) : []; }
const nombre = (n: Nodo) => n.localName || n.nodeName.replace(/^.*:/, "");
function hijo(n: Nodo | undefined, ruta: string): Nodo | undefined {
  return ruta.split("/").reduce<Nodo | undefined>((x, nom) => hijos(x).find((c) => nombre(c) === nom), n);
}
const txt = (n: Nodo | undefined, ruta: string) => (hijo(n, ruta)?.textContent || "").trim();

export function leerXmlRecibido(texto: string) {
  if (texto.length > 3e6) throw new Error("el archivo es demasiado grande");
  const req = createRequire(import.meta.url);
  const { DOMParser } = req("@xmldom/xmldom") as { DOMParser: new (op?: unknown) => { parseFromString(t: string, m: string): { documentElement: Nodo | null } } };
  let raiz: Nodo | null = null;
  try { raiz = new DOMParser({ onError: () => { throw new Error("xml"); } }).parseFromString(texto, "application/xml").documentElement; }
  catch { throw new Error("no es un XML válido"); }
  if (!raiz) throw new Error("no es un XML válido");
  const r = nombre(raiz);
  if (r === "MensajeHacienda") throw new Error("es la respuesta de Hacienda; suba el otro XML (el de la factura)");
  if (r === "MensajeReceptor") throw new Error("es un mensaje de receptor, no una factura");
  const tipo = TIPOS[r];
  if (!tipo) throw new Error("no es un comprobante electrónico de Hacienda");
  const num = (v: string) => (v === "" ? null : Number(v));
  const lineas = hijos(hijo(raiz, "DetalleServicio")).filter((l) => nombre(l) === "LineaDetalle").slice(0, 1000).map((l) => ({
    cabys: txt(l, "CodigoCABYS") || null, detalle: txt(l, "Detalle").slice(0, 200), cantidad: num(txt(l, "Cantidad")),
    precio: num(txt(l, "PrecioUnitario")), monto: num(txt(l, "MontoTotalLinea")),
  }));
  const d = {
    clave: txt(raiz, "Clave"), tipo_doc: tipo, consecutivo_doc: txt(raiz, "NumeroConsecutivo"), fecha_emision: txt(raiz, "FechaEmision"),
    emisor_nombre: txt(raiz, "Emisor/Nombre"), emisor_tipo: txt(raiz, "Emisor/Identificacion/Tipo"), emisor_id: txt(raiz, "Emisor/Identificacion/Numero"),
    emisor_correo: txt(raiz, "Emisor/CorreoElectronico"), receptor_id: txt(raiz, "Receptor/Identificacion/Numero"),
    moneda: txt(raiz, "ResumenFactura/CodigoTipoMoneda/CodigoMoneda") || "CRC", tipo_cambio: Number(txt(raiz, "ResumenFactura/CodigoTipoMoneda/TipoCambio") || 1) || 1,
    total: Number(txt(raiz, "ResumenFactura/TotalComprobante") || 0), impuesto: Number(txt(raiz, "ResumenFactura/TotalImpuesto") || 0), lineas,
  };
  if (!/^\d{50}$/.test(d.clave)) throw new Error("no trae una clave de 50 números");
  if (!d.fecha_emision || isNaN(new Date(d.fecha_emision).getTime())) throw new Error("no trae la fecha de emisión");
  return d;
}

export class Recibidos {
  private db: Base; private f: Facturas;
  esperaConsulta = [2500, 3500, 5000];
  constructor(db: Base, f: Facturas) { this.db = db; this.f = f; }

  agregar(texto: string) {
    const d = leerXmlRecibido(texto);
    const mio = this.f.emisor().identificacion;
    if (d.receptor_id && mio && d.receptor_id.replace(/\D/g, "") !== mio.replace(/\D/g, "") && d.receptor_id !== mio)
      throw new Error(`no viene a su nombre (receptor ${d.receptor_id})`);
    if (this.db.uno("select id from recibidos where clave = ?", [d.clave])) return { repetido: true };
    const id = this.db.ejecutar(`insert into recibidos (clave, tipo_doc, consecutivo_doc, fecha_emision, emisor_nombre, emisor_tipo, emisor_id, emisor_correo,
        receptor_id, moneda, tipo_cambio, total, impuesto, lineas, xml, estado) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.clave, d.tipo_doc, d.consecutivo_doc, d.fecha_emision, d.emisor_nombre, d.emisor_tipo, d.emisor_id, d.emisor_correo, d.receptor_id,
       d.moneda, d.tipo_cambio, d.total, d.impuesto, JSON.stringify(d.lineas), texto, d.tipo_doc === "04" ? "sin_respuesta" : "nuevo"]);
    return { repetido: false, id };
  }

  listar(mes: string, texto = "") {
    const q = `%${String(texto || "").trim().toLowerCase()}%`;
    return this.db.todos(`select id, clave, tipo_doc, consecutivo_doc, fecha_emision, emisor_nombre, emisor_id, moneda, tipo_cambio, total, impuesto,
        mensaje, condicion_impuesto, impuesto_acreditar, estado, motivo, ambiente
      from recibidos where substr(fecha_emision, 1, 7) = ? and (lower(coalesce(emisor_nombre, '')) like ? or emisor_id like ?)
      order by fecha_emision desc, id desc`, [mes, q, q]);
  }
  ver(id: number) {
    const r = this.db.uno("select * from recibidos where id = ?", [id]);
    if (!r) return null;
    const { xml: _x, xml_firmado: _f, respuesta_xml: _r, ...resto } = r;
    return { ...resto, lineas: JSON.parse(String(r.lineas || "[]")), tiene_respuesta: !!r.respuesta_xml };
  }
  xml(id: number, cual: "factura" | "mensaje" | "respuesta") {
    const r = this.db.uno("select clave, xml, xml_firmado, respuesta_xml from recibidos where id = ?", [id]);
    return r ? { clave: String(r.clave), xml: (cual === "factura" ? r.xml : cual === "mensaje" ? r.xml_firmado : r.respuesta_xml) as string | null } : null;
  }
  borrar(id: number) {
    const r = this.db.uno("select estado from recibidos where id = ?", [id]);
    if (!r) return;
    if (!["nuevo", "sin_respuesta"].includes(String(r.estado))) throw new Error("Ya se le contestó a Hacienda: no se puede borrar.");
    this.db.ejecutar("delete from recibidos where id = ?", [id]);
  }

  // mensaje: "1" acepta, "2" acepta en parte, "3" rechaza; condicion del IVA (01..05) y acreditar (para 02 y 05)
  contestar(id: number, op: { mensaje: "1" | "2" | "3"; detalle?: string | null; condicion?: string | null; acreditar?: number | null }) {
    return this.f.enCola(() => this.contestarYa(id, op));
  }
  private async contestarYa(id: number, op: { mensaje: "1" | "2" | "3"; detalle?: string | null; condicion?: string | null; acreditar?: number | null }) {
    const r = this.db.uno("select * from recibidos where id = ?", [id]);
    if (!r) throw new Error("No existe esa factura.");
    if (r.tipo_doc === "04") throw new Error("A los tiquetes no se les contesta.");
    if (!["nuevo", "rechazado"].includes(String(r.estado))) throw new Error("Ya se le contestó a Hacienda.");
    const amb = this.f.ambiente();
    const falta = this.f.faltaConfigurar(amb);
    if (falta.length) throw new Error("Antes, complete en Configuración: " + falta.join("; ") + ".");
    const emisor = this.f.emisor();
    const base = { emisor, mensaje: op.mensaje, detalle: op.detalle || null, condicion: op.condicion || null, acreditar: op.acreditar ?? null,
      recibido: { clave: String(r.clave), emisor_id: String(r.emisor_id), fecha_emision: String(r.fecha_emision), total: Number(r.total), impuesto: Number(r.impuesto) } };
    const prueba = armarMensajeReceptor({ ...base, numero: 1 });                 // revisa los datos antes de gastar un número
    const fila = this.db.uno("select siguiente from consecutivos where ambiente = ? and tipo = ?", [amb, prueba.tipo]);
    const numero = fila ? Number(fila.siguiente) : 1;
    const m = armarMensajeReceptor({ ...base, numero });
    const firmado = await this.f.hacienda.firmar(m.xml, this.f.secreto("p12", amb), dec.decode(this.f.secreto("pin", amb)));
    const d = m.datos as Record<string, unknown>;
    this.db.transaccion(() => {
      if (this.db.tomarConsecutivo(amb, m.tipo) !== numero) throw new Error("El consecutivo cambió. Intente de nuevo.");
      this.db.correr(`update recibidos set ambiente = ?, mensaje = ?, detalle_mensaje = ?, condicion_impuesto = ?, impuesto_acreditar = ?, gasto_aplicable = ?,
          consecutivo = ?, fecha_respuesta = ?, xml_firmado = ?, respuesta_xml = null, estado = 'firmado', motivo = null, actualizado = datetime('now') where id = ?`,
        [amb, op.mensaje, d.detalleMensaje ?? null, d.condicionImpuesto ?? null, d.montoTotalImpuestoAcreditar ?? null, d.montoTotalDeGastoAplicable ?? null,
         m.consecutivo, m.fecha, firmado, id]);
    });
    await this.enviar(id);
    return this.ver(id);
  }

  private marcar(id: number, c: Record<string, unknown>) {
    const ks = Object.keys(c);
    this.db.ejecutar(`update recibidos set ${ks.map((k) => k + " = ?").join(", ")}, actualizado = datetime('now') where id = ?`, [...ks.map((k) => c[k]), id]);
  }

  async enviar(id: number) {
    const r = this.db.uno("select * from recibidos where id = ?", [id]);
    if (!r || !["firmado", "error", "pendiente"].includes(String(r.estado)) || !r.xml_firmado) return this.ver(id);
    const amb = String(r.ambiente) as Ambiente, e = this.f.emisor();
    try {
      const http = await this.f.http(amb);
      await this.f.hacienda.enviarMensaje(http, { clave: String(r.clave), fecha: String(r.fecha_respuesta), consecutivo: String(r.consecutivo),
        emisor: { tipo: String(r.emisor_tipo), numero: String(r.emisor_id) }, receptor: { tipo: e.tipo_id, numero: e.identificacion } }, String(r.xml_firmado));
    } catch (er) {
      const st = (er as { statusCode?: number }).statusCode;
      if (st !== 409 && !/ya (fue|ha sido) recibid|duplicad/i.test(corto(er))) {
        const red = /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network|timeout/i.test(corto(er) + String((er as { cause?: unknown })?.cause || ""));
        this.marcar(id, { estado: red ? "pendiente" : "error", intentos: Number(r.intentos) + 1,
          motivo: red ? "Sin conexión con Hacienda: se envía solo cuando haya internet." : "No llegó a Hacienda: " + corto(er) });
        return this.ver(id);
      }
    }
    this.marcar(id, { estado: "enviado", intentos: Number(r.intentos) + 1, motivo: null });
    for (const ms of this.esperaConsulta) {
      if (ms) await espera(ms);
      await this.consultar(id);
      if (!["enviado", "procesando"].includes(this.estado(id))) break;
    }
    return this.ver(id);
  }
  private estado(id: number) { return String(this.db.uno("select estado from recibidos where id = ?", [id])?.estado || ""); }

  async consultar(id: number) {
    const r = this.db.uno("select * from recibidos where id = ?", [id]);
    if (!r) throw new Error("No existe esa factura.");
    if (["firmado", "error", "pendiente"].includes(String(r.estado))) return this.enviar(id);
    if (!["enviado", "procesando"].includes(String(r.estado))) return this.ver(id);
    try {
      // la respuesta del mensaje de receptor se consulta con clave-consecutivo
      const q = await this.f.hacienda.consultar(await this.f.http(String(r.ambiente) as Ambiente), `${r.clave}-${r.consecutivo}`);
      if (q.estado !== "procesando") this.marcar(id, { estado: q.estado, respuesta_xml: q.respuestaXml,
        motivo: q.estado === "aceptado" ? null : (q.motivo || motivoRechazo(q.respuestaXml) || "Hacienda rechazó la respuesta.") });
      else this.marcar(id, { estado: "procesando" });
    } catch { /* se consulta después */ }
    return this.ver(id);
  }

  async procesarPendientes() {
    const ids = this.db.todos("select id from recibidos where estado in ('firmado', 'pendiente', 'enviado', 'procesando') order by id").map((x) => Number(x.id));
    for (const id of ids) await this.consultar(id);
    return ids.length;
  }

  // gastos del mes (en colones): lo aceptado (todo o en parte) y el IVA que se acredita
  reporteMes(mes: string) {
    const rs = this.db.todos(`select tipo_doc, total, impuesto, tipo_cambio, impuesto_acreditar, mensaje from recibidos
      where substr(fecha_emision, 1, 7) = ? and estado = 'aceptado' and mensaje in ('1', '2')`, [mes]);
    let total = 0, iva = 0, acreditable = 0;
    for (const r of rs) {
      const s = r.tipo_doc === "03" ? -1 : 1, tc = Number(r.tipo_cambio) || 1;
      total += s * Number(r.total) * tc; iva += s * Number(r.impuesto) * tc; acreditable += s * Number(r.impuesto_acreditar || 0) * tc;
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const sinContestar = Number(this.db.uno("select count(*) as n from recibidos where substr(fecha_emision, 1, 7) = ? and estado in ('nuevo', 'rechazado', 'error', 'firmado', 'pendiente')", [mes])?.n || 0);
    return { cantidad: rs.length, total: r2(total), iva: r2(iva), iva_acreditable: r2(acreditable), sin_contestar: sinContestar };
  }
}
