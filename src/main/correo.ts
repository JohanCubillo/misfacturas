// =====================================================================
//  Correo al cliente: PDF + XML firmado + respuesta de Hacienda.
//  Sale por SMTP (por ejemplo Gmail con una "contraseña de aplicación").
// =====================================================================
import { createRequire } from "node:module";
import type { Base } from "./db.ts";
import type { Cofre, Facturas } from "./facturas.ts";
import { colones } from "../motor/pdf.ts";

export type ConfigCorreo = {
  servidor?: string; puerto?: number; seguro?: boolean; usuario?: string; nombre?: string;
  copia?: boolean;          // mandarse copia a uno mismo
  automatico?: boolean;     // mandar solo cuando Hacienda acepta
};
type Transporte = { sendMail(m: Record<string, unknown>): Promise<unknown> };
export type CrearTransporte = (op: Record<string, unknown>) => Transporte;

const NOMBRES: Record<string, string> = { "01": "factura electrónica", "03": "nota de crédito electrónica", "04": "tiquete electrónico" };
const esc = (t: unknown) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const dec = new TextDecoder();

function nodemailer(): CrearTransporte {
  const req = createRequire(import.meta.url);
  return (op) => (req("nodemailer") as { createTransport: CrearTransporte }).createTransport(op);
}

export class Correo {
  private db: Base; private cofre: Cofre; private facturas: Facturas; private crear: CrearTransporte;
  constructor(db: Base, cofre: Cofre, facturas: Facturas, crear: CrearTransporte = nodemailer()) {
    this.db = db; this.cofre = cofre; this.facturas = facturas; this.crear = crear;
  }

  config(): ConfigCorreo { return this.db.leer<ConfigCorreo>("correo", {}); }
  listo(): boolean {
    const c = this.config();
    return !!(c.servidor && c.usuario && this.db.leer<string | null>("sec:smtp", null));
  }
  guardarClave(clave: string) { this.db.poner("sec:smtp", this.cofre.cifrar(new TextEncoder().encode(clave))); }

  private transporte() {
    const c = this.config(), s = this.db.leer<string | null>("sec:smtp", null);
    if (!c.servidor || !c.usuario || !s) throw new Error("Falta configurar el correo (Configuración → Correo).");
    const puerto = Number(c.puerto) || 465;
    return this.crear({ host: c.servidor, port: puerto, secure: c.seguro ?? puerto === 465,
      auth: { user: c.usuario, pass: dec.decode(this.cofre.descifrar(s)) }, connectionTimeout: 20000 });
  }
  private remitente() {
    const c = this.config(), e = this.facturas.emisor();
    return { name: c.nombre || e.nombre_comercial || e.nombre, address: String(c.usuario) };
  }

  async probar(para?: string) {
    const c = this.config();
    await this.transporte().sendMail({ from: this.remitente(), to: para || c.usuario, subject: "Prueba de Mis Facturas",
      text: "Si le llegó este correo, el envío de facturas por correo está listo." });
    return { ok: true };
  }

  // manda el comprobante; para = otro correo (si no, el del cliente)
  async enviar(id: number, para?: string | null) {
    const d = this.facturas.documento(id) as Record<string, unknown> | null;
    if (!d) throw new Error("No existe ese comprobante.");
    if (d.estado !== "aceptado") throw new Error("Se manda cuando Hacienda lo acepta.");
    const datos = d.datos as Record<string, Record<string, unknown>>;
    const rc = datos.receptor || {}, em = datos.emisor || {};
    const destino = String(para || rc.correoElectronico || "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(destino)) throw new Error("Ese comprobante no tiene correo del cliente.");
    const negocio = String(em.nombreComercial || em.nombre || "");
    const nombre = NOMBRES[String(d.tipo)] || "comprobante electrónico";
    const prueba = d.ambiente !== "produccion";
    const total = colones(d.total).replace("¢", "₡");
    const clave = String(d.clave);
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1d1d1b;max-width:560px">
      <p>Hola${rc.nombre ? ", " + esc(rc.nombre) : ""}:</p>
      <p>Le envío la <b>${esc(nombre)}</b> N.º <b>${esc(d.consecutivo)}</b> por <b>${esc(total)}</b>, aceptada por el Ministerio de Hacienda.</p>
      <p>Van adjuntos el PDF, el XML del comprobante y la respuesta de Hacienda.</p>
      ${prueba ? '<p style="color:#b00"><b>Este es un comprobante de PRUEBAS: no tiene validez.</b></p>' : ""}
      <p>Saludos,<br>${esc(negocio)}</p>
      <p style="font-size:12px;color:#666">Clave: ${esc(clave)}</p></div>`;
    const firmado = this.facturas.xml(id, "firmado")?.xml || "", resp = this.facturas.xml(id, "respuesta")?.xml || "";
    const adjuntos: Record<string, unknown>[] = [
      { filename: `${clave}.pdf`, content: Buffer.from(this.facturas.pdf(id)), contentType: "application/pdf" },
      { filename: `${clave}.xml`, content: firmado, contentType: "application/xml" },
    ];
    if (resp) adjuntos.push({ filename: `${clave}-respuesta.xml`, content: resp, contentType: "application/xml" });
    const c = this.config();
    try {
      await this.transporte().sendMail({
        from: this.remitente(), to: destino, ...(c.copia ? { bcc: c.usuario } : {}),
        subject: `${prueba ? "[PRUEBAS] " : ""}${nombre.charAt(0).toUpperCase() + nombre.slice(1)} N.º ${d.consecutivo} · ${negocio}`,
        html, text: `Le envío la ${nombre} N.º ${d.consecutivo} por ${total}. Van adjuntos el PDF y los XML.\n\nClave: ${clave}`,
        attachments: adjuntos,
      });
      this.db.ejecutar("update documentos set correo_estado = 'enviado', correo_detalle = ? where id = ?", [destino, id]);
      return { ok: true, para: destino };
    } catch (e) {
      const m = String((e as Error)?.message || e).replace(/\s+/g, " ").slice(0, 300);
      this.db.ejecutar("update documentos set correo_estado = 'error', correo_detalle = ? where id = ?", [m, id]);
      throw new Error(/invalid login|username and password|535/i.test(m)
        ? "El servidor de correo no aceptó el usuario o la contraseña. En Gmail se usa una «contraseña de aplicación», no la normal."
        : "No se pudo mandar el correo: " + m);
    }
  }

  // al aceptar Hacienda: si está en automático y el cliente tiene correo
  async alAceptar(id: number) {
    if (!this.config().automatico || !this.listo()) return;
    const d = this.facturas.documento(id) as Record<string, unknown> | null;
    const r = (d?.datos as Record<string, Record<string, unknown>> | undefined)?.receptor;
    if (!d || !["01", "03"].includes(String(d.tipo)) || !r?.correoElectronico) return;
    try { await this.enviar(id); } catch { /* queda anotado en el comprobante */ }
  }
}
