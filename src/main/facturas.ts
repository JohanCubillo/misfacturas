// =====================================================================
//  Emitir, enviar y consultar comprobantes. Lo usa la ventana del programa
//  (por medio de main.ts) y las pruebas (tests/), que le pasan otra "conexión".
// =====================================================================
import {
  armarComprobante, armarNotaCredito, firmar, conectar, enviar, enviarMensaje, consultar, revisarEmisor, TARIFAS,
  type Emisor, type Linea, type Comprobante,
} from "../motor/comprobante.ts";
import { pdfComprobante, type Logo } from "../motor/pdf.ts";
import type { Base, Fila } from "./db.ts";

export type Ambiente = "pruebas" | "produccion";
// guarda cifrado lo secreto (en el programa: el cifrado de Windows)
export type Cofre = { cifrar(b: Uint8Array): string; descifrar(s: string): Uint8Array };
// la conexión con Hacienda (en las pruebas se cambia por una de mentira)
export type Hacienda = {
  conectar(amb: Ambiente, usuario: string, clave: string): Promise<unknown>;
  enviar(http: unknown, c: { clave: string; fechaEmision: string; doc: Record<string, unknown> }, firmado: string): Promise<unknown>;
  consultar(http: unknown, clave: string): Promise<{ estado: string; respuestaXml: string | null; motivo: string | null }>;
  firmar(xml: string, p12: Uint8Array, pin: string): Promise<string>;
  // respuesta a una factura recibida (mensaje de receptor)
  enviarMensaje(http: unknown, m: { clave: string; fecha: string; emisor: { tipo: string; numero: string }; receptor: { tipo: string; numero: string }; consecutivo: string }, firmado: string): Promise<unknown>;
};
export const haciendaReal: Hacienda = { conectar: conectar as never, enviar: enviar as never, consultar: consultar as never, firmar, enviarMensaje: enviarMensaje as never };

export type DatosEmisor = Omit<Emisor, "sucursal" | "terminal" | "proveedor_sistemas"> & { sucursal?: string; terminal?: string };
export type LineaBorrador = { detalle: string; cabys: string; cantidad: number; precio: number; iva_codigo: string; con_iva?: boolean; servicio?: boolean; unidad?: string | null };
export type Borrador = {
  tipo: "01" | "04"; cliente_id?: number | null;
  receptor?: { tipo_id: string; identificacion: string; nombre: string; correo?: string | null; actividad?: string | null } | null;
  lineas: LineaBorrador[]; condicion?: "contado" | "credito"; dias?: number; medio?: string;
  nota?: string | null; reemplaza_id?: number | null;
};

const enc = new TextEncoder(), dec = new TextDecoder();
const esRed = (e: unknown) => /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket|network|timeout|aborted/i.test(String((e as Error)?.message || e) + " " + String((e as { cause?: unknown })?.cause || ""));
const yaRecibido = (e: unknown) => /ya (fue|ha sido) (recibid|procesad|registrad)|duplicad/i.test(String((e as Error)?.message || e));
const corto = (e: unknown) => String((e as Error)?.message || e).replace(/\s+/g, " ").slice(0, 400);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Facturas {
  conexiones = new Map<string, { http: unknown; hasta: number }>();
  private cola: Promise<unknown> = Promise.resolve();      // se emite de uno en uno (consecutivos)
  esperaConsulta = [2500, 4000, 6000, 8000];                 // las pruebas la ponen en 0

  private db: Base; private cofre: Cofre; hacienda: Hacienda;
  private alAceptar?: (id: number) => Promise<void> | void;
  constructor(db: Base, cofre: Cofre, hacienda: Hacienda = haciendaReal, alAceptar?: (id: number) => Promise<void> | void) {
    this.db = db; this.cofre = cofre; this.hacienda = hacienda; this.alAceptar = alAceptar;
  }

  // ---------- configuración ----------
  ambiente(): Ambiente { return this.db.leer<{ ambiente?: Ambiente }>("hacienda", {}).ambiente === "produccion" ? "produccion" : "pruebas"; }
  emisor(): Emisor {
    const e = this.db.leer<Partial<DatosEmisor>>("emisor", {});
    return { ...(e as DatosEmisor), sucursal: e.sucursal || "001", terminal: e.terminal || "00001",
             proveedor_sistemas: String(e.identificacion || "") };   // sistema propio: el proveedor es el mismo emisor
  }
  faltaConfigurar(amb = this.ambiente()): string[] {
    const f = revisarEmisor(this.emisor()).map((x) => "Datos del emisor: " + x);
    const h = this.db.leer<Record<string, string>>("hacienda", {});
    if (!h["usuario_" + amb]) f.push(`Usuario de Hacienda (${amb})`);
    for (const [k, n] of [["clave", "Contraseña de Hacienda"], ["p12", "Llave criptográfica (.p12)"], ["pin", "PIN de la llave"]])
      if (!this.db.leer<string | null>(`sec:${k}_${amb}`, null)) f.push(`${n} (${amb})`);
    return f;
  }
  guardarSecreto(nombre: "clave" | "p12" | "pin", amb: Ambiente, valor: Uint8Array | string) {
    const bytes = typeof valor === "string" ? enc.encode(valor) : valor;
    this.db.poner(`sec:${nombre}_${amb}`, this.cofre.cifrar(bytes));
    this.conexiones.delete(amb);
  }
  secreto(nombre: string, amb: Ambiente): Uint8Array {
    const s = this.db.leer<string | null>(`sec:${nombre}_${amb}`, null);
    if (!s) throw new Error(`Falta configurar: ${nombre === "p12" ? "la llave criptográfica" : nombre === "pin" ? "el PIN de la llave" : "la contraseña de Hacienda"} (${amb}).`);
    return this.cofre.descifrar(s);
  }

  async http(amb: Ambiente) {
    const c = this.conexiones.get(amb);
    if (c && c.hasta > Date.now()) return c.http;
    const usuario = this.db.leer<Record<string, string>>("hacienda", {})["usuario_" + amb];
    const http = await this.hacienda.conectar(amb, usuario, dec.decode(this.secreto("clave", amb)));
    this.conexiones.set(amb, { http, hasta: Date.now() + 4 * 60e3 });
    return http;
  }
  async probarConexion(amb: Ambiente) {
    this.conexiones.delete(amb);
    await this.http(amb);
    // también se prueba la llave: firmar un texto no sirve, así que se arma y firma un tiquete de prueba sin enviarlo
    const c = armarComprobante({ tipo: "04", numero: 1, emisor: this.emisor(), lineas: [{ cabys: "8314100000000", detalle: "Prueba", cantidad: 1, precio: 113, iva_codigo: "08", servicio: true }] });
    await this.hacienda.firmar(c.xml, this.secreto("p12", amb), dec.decode(this.secreto("pin", amb)));
    return { ok: true };
  }

  // ---------- emitir ----------
  emitir(b: Borrador) { return this.enCola(() => this.emitirYa(b)); }
  notaCredito(id: number, motivo: string, errorMaterial = false) { return this.enCola(() => this.notaYa(id, motivo, errorMaterial)); }
  enCola<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.cola.then(fn, fn);
    this.cola = p.catch(() => undefined);
    return p;
  }

  private lineas(ls: LineaBorrador[]): Linea[] {
    return (ls || []).map((l) => {
      const t = TARIFAS[l.iva_codigo];
      if (t === undefined) throw new Error(`“${l.detalle}”: escoja la tarifa de IVA.`);
      const precio = Number(l.precio);
      return { cabys: String(l.cabys || "").trim(), detalle: String(l.detalle || "").trim(), cantidad: Number(l.cantidad),
        precio: l.con_iva ? precio : Math.round(precio * (1 + t / 100) * 1e5) / 1e5,       // el motor recibe el precio con IVA
        iva_codigo: l.iva_codigo, servicio: l.servicio !== false, unidad: l.unidad || null };
    });
  }

  private receptor(b: Borrador) {
    if (b.cliente_id) {
      const c = this.db.uno("select * from clientes where id = ?", [b.cliente_id]);
      if (!c) throw new Error("Ese cliente ya no existe.");
      return { tipo_id: String(c.tipo_id || ""), identificacion: String(c.identificacion || ""), nombre: String(c.nombre),
               correo: (c.correo as string) || null, actividad: (c.actividad as string) || null };
    }
    return b.receptor || null;
  }

  private async emitirYa(b: Borrador) {
    const amb = this.ambiente();
    const falta = this.faltaConfigurar(amb);
    if (falta.length) throw new Error("Antes de facturar, complete en Configuración: " + falta.join("; ") + ".");
    const receptor = this.receptor(b);
    let reemplaza = null as { clave: string; fechaEmision: string } | null;
    if (b.reemplaza_id) {
      const r = this.db.uno("select clave, fecha_emision, estado from documentos where id = ?", [b.reemplaza_id]);
      if (!r || r.estado !== "rechazado") throw new Error("Solo se reemplaza un comprobante que Hacienda rechazó.");
      reemplaza = { clave: String(r.clave), fechaEmision: String(r.fecha_emision) };
    }
    const numero = this.siguiente(amb, b.tipo);
    const c = armarComprobante({
      tipo: b.tipo, numero, emisor: this.emisor(), lineas: this.lineas(b.lineas), receptor,
      pagos: [{ metodo: b.medio || "transferencia", monto: 1 }],   // un solo medio: se lleva todo el total
      credito: b.condicion === "credito" ? { dias: Number(b.dias) || 30 } : null, reemplaza,
    });
    return await this.firmarGuardarEnviar(amb, c, { cliente_id: b.cliente_id || null, cliente_nombre: receptor?.nombre || "Cliente de contado",
      nota: b.nota || null, reemplaza_id: b.reemplaza_id || null, referencia_id: null });
  }

  private async notaYa(id: number, motivo: string, errorMaterial: boolean) {
    const o = this.db.uno("select * from documentos where id = ?", [id]);
    if (!o) throw new Error("No existe ese comprobante.");
    if (o.estado !== "aceptado") throw new Error("Solo se le hace nota de crédito a un comprobante aceptado por Hacienda.");
    if (o.tipo === "03") throw new Error("A una nota de crédito no se le hace otra nota de crédito.");
    if (this.db.uno("select id from documentos where referencia_id = ? and tipo = '03' and estado not in ('rechazado', 'error')", [id]))
      throw new Error("Ese comprobante ya tiene nota de crédito.");
    const amb = String(o.ambiente) as Ambiente;
    if (amb !== this.ambiente()) throw new Error(`Ese comprobante es del ambiente de ${amb}; cambie el ambiente en Configuración para anularlo.`);
    const c = armarNotaCredito({
      numero: this.siguiente(amb, "03"), emisor: this.emisor(), motivo, codigo: errorMaterial ? "13" : "01",
      original: { tipo: String(o.tipo), clave: String(o.clave), fechaEmision: String(o.fecha_emision), doc: JSON.parse(String(o.datos)) },
    });
    return await this.firmarGuardarEnviar(amb, c, { cliente_id: (o.cliente_id as number) || null, cliente_nombre: String(o.cliente_nombre || ""),
      nota: null, reemplaza_id: null, referencia_id: id });
  }

  private siguiente(amb: Ambiente, tipo: string): number {
    const f = this.db.uno("select siguiente from consecutivos where ambiente = ? and tipo = ?", [amb, tipo]);
    return f ? Number(f.siguiente) : 1;
  }

  private async firmarGuardarEnviar(amb: Ambiente, c: Comprobante, extra: { cliente_id: number | null; cliente_nombre: string; nota: string | null; reemplaza_id: number | null; referencia_id: number | null }) {
    const firmado = await this.hacienda.firmar(c.xml, this.secreto("p12", amb), dec.decode(this.secreto("pin", amb)));
    const numero = Number(c.consecutivo.slice(10));
    const id = this.db.transaccion(() => {
      const n = this.db.tomarConsecutivo(amb, c.tipo);
      if (n !== numero) throw new Error("El consecutivo cambió mientras se firmaba. Intente de nuevo.");
      return this.db.correr(`insert into documentos (ambiente, tipo, numero, clave, consecutivo, fecha_emision, cliente_id, cliente_nombre,
          datos, xml_firmado, estado, total, impuesto, referencia_id, reemplaza_id, nota)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'firmado', ?, ?, ?, ?, ?)`,
        [amb, c.tipo, numero, c.clave, c.consecutivo, c.fechaEmision, extra.cliente_id, extra.cliente_nombre,
         JSON.stringify(c.doc), firmado, c.total, c.impuesto, extra.referencia_id, extra.reemplaza_id, extra.nota]);
    });
    await this.enviarDoc(id);
    if (this.estado(id) === "enviado") await this.esperarRespuesta(id);
    return this.documento(id);
  }

  // ---------- enviar y consultar ----------
  private estado(id: number) { return String(this.db.uno("select estado from documentos where id = ?", [id])?.estado || ""); }
  private marcar(id: number, campos: Record<string, unknown>) {
    const ks = Object.keys(campos);
    this.db.ejecutar(`update documentos set ${ks.map((k) => k + " = ?").join(", ")}, actualizado = datetime('now') where id = ?`, [...ks.map((k) => campos[k]), id]);
  }

  async enviarDoc(id: number) {
    const d = this.db.uno("select * from documentos where id = ?", [id]);
    if (!d || !["firmado", "pendiente"].includes(String(d.estado))) return;
    const amb = String(d.ambiente) as Ambiente;
    try {
      const http = await this.http(amb);
      await this.hacienda.enviar(http, { clave: String(d.clave), fechaEmision: String(d.fecha_emision), doc: JSON.parse(String(d.datos)) }, String(d.xml_firmado));
      this.marcar(id, { estado: "enviado", motivo: null, intentos: Number(d.intentos) + 1 });
    } catch (e) {
      if (yaRecibido(e)) return this.marcar(id, { estado: "enviado", motivo: null });
      if (esRed(e)) return this.marcar(id, { estado: "pendiente", intentos: Number(d.intentos) + 1,
        motivo: "Sin conexión con Hacienda: se vuelve a enviar solo cuando haya internet." });
      this.conexiones.delete(amb);
      this.marcar(id, { estado: "error", intentos: Number(d.intentos) + 1, motivo: "Hacienda no lo recibió: " + corto(e) });
    }
  }

  private async esperarRespuesta(id: number) {
    for (const ms of this.esperaConsulta) {
      if (ms) await espera(ms);
      await this.consultarDoc(id);
      if (!["enviado", "procesando"].includes(this.estado(id))) return;
    }
  }

  async consultarDoc(id: number) {
    let d = this.db.uno("select * from documentos where id = ?", [id]);
    if (!d) throw new Error("No existe ese comprobante.");
    if (["firmado", "pendiente", "error"].includes(String(d.estado))) {
      if (d.estado === "error") this.marcar(id, { estado: "pendiente" });          // se intenta enviar de nuevo
      await this.enviarDoc(id);
      if (this.estado(id) !== "enviado") return this.documento(id);
      d = this.db.uno("select * from documentos where id = ?", [id])!;
    }
    try {
      const r = await this.hacienda.consultar(await this.http(String(d.ambiente) as Ambiente), String(d.clave));
      const antes = String(d.estado);
      this.marcar(id, { estado: r.estado === "procesando" ? "procesando" : r.estado, respuesta_xml: r.respuestaXml ?? d.respuesta_xml ?? null, motivo: r.motivo });
      if (r.estado === "aceptado" && antes !== "aceptado" && this.alAceptar) {
        try { await this.alAceptar(id); } catch (e) { console.warn("después de aceptado:", e); }
      }
    } catch (e) {
      if (!esRed(e)) this.marcar(id, { motivo: "No se pudo consultar: " + corto(e) });
    }
    return this.documento(id);
  }

  // lo que quedó sin enviar o sin respuesta (al abrir el programa y cada rato)
  async procesarPendientes() {
    const ids = this.db.todos(`select id from documentos where estado in ('firmado', 'pendiente', 'enviado', 'procesando')
      and creado > datetime('now', '-30 days') order by id`).map((f) => Number(f.id));
    for (const id of ids) await this.consultarDoc(id);
    return ids.length;
  }

  // ---------- leer ----------
  documento(id: number) {
    const d = this.db.uno(`select d.*, (select n.id from documentos n where n.referencia_id = d.id and n.tipo = '03' and n.estado not in ('rechazado', 'error')) as nota_id
      from documentos d where d.id = ?`, [id]);
    if (!d) return null;
    const { xml_firmado: _x, respuesta_xml: _r, ...resto } = d;
    return { ...resto, datos: JSON.parse(String(d.datos)), tiene_respuesta: !!d.respuesta_xml };
  }
  listar(mes: string, texto = "") {
    const q = `%${String(texto || "").trim().toLowerCase()}%`;
    return this.db.todos(`select d.id, d.ambiente, d.tipo, d.numero, d.consecutivo, d.clave, d.fecha_emision, d.cliente_nombre, d.total, d.impuesto,
        d.estado, d.motivo, d.correo_estado, d.referencia_id, d.reemplaza_id,
        (select n.id from documentos n where n.referencia_id = d.id and n.tipo = '03' and n.estado not in ('rechazado', 'error')) as nota_id,
        (select r.id from documentos r where r.reemplaza_id = d.id) as reemplazo_id
      from documentos d where substr(d.fecha_emision, 1, 7) = ? and (lower(coalesce(d.cliente_nombre, '')) like ? or d.consecutivo like ?)
      order by d.fecha_emision desc, d.id desc`, [mes, q, q]);
  }
  xml(id: number, cual: "firmado" | "respuesta") {
    const d = this.db.uno("select clave, xml_firmado, respuesta_xml from documentos where id = ?", [id]);
    return d ? { clave: String(d.clave), xml: (cual === "firmado" ? d.xml_firmado : d.respuesta_xml) as string | null } : null;
  }
  pdf(id: number): Uint8Array {
    const d = this.db.uno("select * from documentos where id = ?", [id]);
    if (!d) throw new Error("No existe ese comprobante.");
    const pdf = this.db.leer<{ logo?: Logo | null; nota?: string }>("pdf", {});
    const nota = [d.nota, pdf.nota].filter((x) => String(x || "").trim()).join("\n");
    return pdfComprobante({ tipo: String(d.tipo), datos: JSON.parse(String(d.datos)), ambiente: String(d.ambiente), estado: String(d.estado), logo: pdf.logo || null, nota });
  }

  // ---------- reporte del mes (para la declaración del IVA) ----------
  reporteMes(mes: string) {
    const amb = this.ambiente();
    const docs = this.db.todos(`select tipo, total, impuesto, datos from documentos where ambiente = ? and estado = 'aceptado' and substr(fecha_emision, 1, 7) = ?`, [amb, mes]);
    const porTarifa = new Map<string, { base: number; iva: number }>();
    let ventas = 0, iva = 0, notas = 0, ivaNotas = 0, cant = 0, cantNotas = 0;
    for (const d of docs) {
      const signo = d.tipo === "03" ? -1 : 1;
      if (signo < 0) { notas += Number(d.total); ivaNotas += Number(d.impuesto); cantNotas++; } else { ventas += Number(d.total); iva += Number(d.impuesto); cant++; }
      const datos = JSON.parse(String(d.datos)) as { detalleServicio?: Fila[] };
      for (const l of datos.detalleServicio || []) {
        const imp = ((l.impuesto || []) as Fila[])[0];
        const k = String(imp?.codigoTarifaIVA || "sin");
        const t = porTarifa.get(k) || { base: 0, iva: 0 };
        t.base += signo * Number(l.subTotal ?? l.montoTotal ?? 0);
        t.iva += signo * Number(l.impuestoNeto ?? imp?.monto ?? 0);
        porTarifa.set(k, t);
      }
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return { mes, ambiente: amb, comprobantes: cant, notas: cantNotas, total_ventas: r2(ventas), total_notas: r2(notas), neto: r2(ventas - notas),
      iva_ventas: r2(iva), iva_notas: r2(ivaNotas), iva_neto: r2(iva - ivaNotas),
      por_tarifa: [...porTarifa.entries()].map(([codigo, v]) => ({ codigo, tarifa: TARIFAS[codigo] ?? null, base: r2(v.base), iva: r2(v.iva) })) };
  }
}
