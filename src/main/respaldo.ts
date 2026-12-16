// Respaldo de la base (una copia por día en la carpeta escogida; se guardan las últimas 60)
// y exportación de un mes (PDF + XML de cada comprobante aceptado) para el contador.
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Base } from "./db.ts";
import type { Facturas } from "./facturas.ts";

const hoy = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);   // fecha de Costa Rica

export function respaldar(db: Base, carpeta?: string | null) {
  const dir = carpeta || db.leer<{ carpeta?: string }>("respaldo", {}).carpeta;
  if (!dir) throw new Error("Escoja la carpeta del respaldo (Configuración → Respaldo). Lo mejor es una carpeta de Google Drive u OneDrive.");
  if (!existsSync(dir)) throw new Error("No se encuentra la carpeta del respaldo: " + dir);
  const archivo = join(dir, `misfacturas-${hoy()}.db`);
  writeFileSync(archivo, db.bytes());
  const viejos = readdirSync(dir).filter((f) => /^misfacturas-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of viejos.slice(0, Math.max(0, viejos.length - 60))) { try { unlinkSync(join(dir, f)); } catch { /* sigue */ } }
  const info = { carpeta: dir, ultimo: new Date().toISOString(), archivo };
  db.poner("respaldo", info);
  return info;
}

// una vez al día, si hay carpeta escogida
export function respaldoDelDia(db: Base) {
  const r = db.leer<{ carpeta?: string; ultimo?: string }>("respaldo", {});
  if (!r.carpeta) return null;
  if (r.ultimo && new Date(new Date(r.ultimo).getTime() - 6 * 3600e3).toISOString().slice(0, 10) === hoy()) return null;
  try { return respaldar(db, r.carpeta); } catch { return null; }
}

export function exportarMes(f: Facturas, db: Base, mes: string, carpeta: string) {
  const dir = join(carpeta, `Facturas ${mes}`);
  mkdirSync(dir, { recursive: true });
  const docs = db.todos("select id, consecutivo, tipo from documentos where estado = 'aceptado' and substr(fecha_emision, 1, 7) = ? order by id", [mes]);
  for (const d of docs) {
    const id = Number(d.id), nombre = `${d.tipo === "03" ? "NC" : d.tipo === "04" ? "TE" : "FE"}-${d.consecutivo}`;
    writeFileSync(join(dir, nombre + ".pdf"), f.pdf(id));
    const x = f.xml(id, "firmado"), r = f.xml(id, "respuesta");
    if (x?.xml) writeFileSync(join(dir, nombre + ".xml"), x.xml);
    if (r?.xml) writeFileSync(join(dir, nombre + "-respuesta.xml"), r.xml);
  }
  // y las facturas que le llegaron (gastos), con la respuesta que se le dio a Hacienda
  const recs = db.todos("select clave, emisor_nombre, xml, xml_firmado, respuesta_xml from recibidos where substr(fecha_emision, 1, 7) = ? order by id", [mes]);
  if (recs.length) {
    const dg = join(dir, "Gastos");
    mkdirSync(dg, { recursive: true });
    for (const r of recs) {
      const nombre = `${String(r.emisor_nombre || "proveedor").replace(/[^\p{L}\p{N} .-]/gu, "").trim().slice(0, 40) || "proveedor"} ${String(r.clave).slice(21, 41)}`;
      writeFileSync(join(dg, nombre + ".xml"), String(r.xml));
      if (r.xml_firmado) writeFileSync(join(dg, nombre + "-mensaje.xml"), String(r.xml_firmado));
      if (r.respuesta_xml) writeFileSync(join(dg, nombre + "-respuesta.xml"), String(r.respuesta_xml));
    }
  }
  return { carpeta: dir, cantidad: docs.length, gastos: recs.length };
}
