// =====================================================================
//  Todo lo que la pantalla le puede pedir al programa ("mf:canal").
//  No depende de Electron: main.ts le pasa las ventanas de archivos y las
//  pruebas de la pantalla (tests/) lo corren con Node.
// =====================================================================
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { Base } from "./db.ts";
import type { Facturas, Ambiente, Borrador } from "./facturas.ts";
import type { Correo, ConfigCorreo } from "./correo.ts";
import type { Recibidos } from "./recibidos.ts";
import { buscarCabys, buscarContribuyente } from "./consultas.ts";
import { respaldar, exportarMes } from "./respaldo.ts";
import { TARIFAS, NOMBRES_TARIFA, motivoRechazo } from "../motor/comprobante.ts";

export type Manejador = (datos: Record<string, any>) => unknown;     // eslint-disable-line @typescript-eslint/no-explicit-any
// lo que depende de Electron (ventanas de archivo, abrir con Windows…) llega desde main.ts; las pruebas pasan otro
export type Contexto = {
  db: Base; facturas: Facturas; correo: Correo; recibidos: Recibidos; version: string; archivo: string; temporal: string; documentos: string;
  escogerArchivo(titulo: string, filtros: { name: string; extensions: string[] }[]): Promise<string | null>;
  escogerArchivos(titulo: string, filtros: { name: string; extensions: string[] }[]): Promise<string[]>;
  escogerCarpeta(titulo: string): Promise<string | null>;
  guardarComo(nombre: string): Promise<string | null>;
  abrir(ruta: string): Promise<string>;              // "" si se abrió
  reiniciar(): void;
};
export function crearManejadores(ctx: Contexto): Record<string, Manejador> {
  const { db, facturas, correo, recibidos } = ctx;
  const ARCHIVO = () => ctx.archivo;
  const h: Record<string, Manejador> = {
    "inicio": () => ({
      version: ctx.version, ambiente: facturas.ambiente(), falta: facturas.faltaConfigurar(),
      tarifas: Object.keys(TARIFAS).map((c) => ({ codigo: c, tarifa: TARIFAS[c], nombre: NOMBRES_TARIFA[c] || c })),
      correo_listo: correo.listo(), respaldo: db.leer("respaldo", {}), archivo: ARCHIVO(),
    }),
    // configuración (sin secretos: de esos solo se dice si están puestos)
    "config:leer": () => {
      const hc = db.leer<Record<string, string>>("hacienda", {});
      const tiene = (k: string) => !!db.leer<string | null>("sec:" + k, null);
      return {
        emisor: db.leer("emisor", {}), hacienda: { ambiente: facturas.ambiente(), usuario_pruebas: hc.usuario_pruebas || "", usuario_produccion: hc.usuario_produccion || "" },
        secretos: Object.fromEntries(["pruebas", "produccion"].flatMap((a) => ["clave", "p12", "pin"].map((k) => [`${k}_${a}`, tiene(`${k}_${a}`)]))),
        correo: correo.config(), correo_clave: tiene("smtp"), pdf: db.leer("pdf", {}), respaldo: db.leer("respaldo", {}),
        consecutivos: db.todos("select ambiente, tipo, siguiente from consecutivos"),
      };
    },
    "config:emisor": (d) => { db.poner("emisor", limpiarEmisor(d)); return { ok: true, falta: facturas.faltaConfigurar() }; },
    "config:hacienda": (d) => {
      const amb: Ambiente = d.ambiente === "produccion" ? "produccion" : "pruebas";
      const actual = db.leer<Record<string, string>>("hacienda", {});
      db.poner("hacienda", { ...actual, ambiente: amb, usuario_pruebas: String(d.usuario_pruebas ?? actual.usuario_pruebas ?? "").trim(), usuario_produccion: String(d.usuario_produccion ?? actual.usuario_produccion ?? "").trim() });
      for (const a of ["pruebas", "produccion"] as Ambiente[]) {
        if (d["clave_" + a]) facturas.guardarSecreto("clave", a, String(d["clave_" + a]));
        if (d["pin_" + a]) facturas.guardarSecreto("pin", a, String(d["pin_" + a]));
      }
      return { ok: true, falta: facturas.faltaConfigurar() };
    },
    "config:llave": async (d) => {
      const amb: Ambiente = d.ambiente === "produccion" ? "produccion" : "pruebas";
      const ruta = await ctx.escogerArchivo(`Llave criptográfica de ${amb}`, [{ name: "Llave criptográfica", extensions: ["p12", "pfx"] }]);
      if (!ruta) return { ok: false };
      facturas.guardarSecreto("p12", amb, new Uint8Array(readFileSync(ruta)));
      return { ok: true, falta: facturas.faltaConfigurar() };
    },
    "config:probar": async (d) => facturas.probarConexion(d.ambiente === "produccion" ? "produccion" : "pruebas"),
    "config:consecutivo": (d) => {
      const n = Math.round(Number(d.siguiente));
      if (!(n >= 1 && n <= 9999999999)) throw new Error("Número no válido.");
      const amb = d.ambiente === "produccion" ? "produccion" : "pruebas";
      const usado = ["05", "06", "07"].includes(String(d.tipo))
        ? Number(db.uno("select max(cast(substr(consecutivo, 11) as integer)) as n from recibidos where ambiente = ? and substr(consecutivo, 9, 2) = ?", [amb, d.tipo])?.n || 0)
        : Number(db.uno("select max(numero) as n from documentos where ambiente = ? and tipo = ?", [amb, d.tipo])?.n || 0);
      if (n <= usado) throw new Error(`Ya se usó hasta el ${usado}: el siguiente tiene que ser mayor.`);
      db.ejecutar("insert into consecutivos (ambiente, tipo, siguiente) values (?, ?, ?) on conflict(ambiente, tipo) do update set siguiente = excluded.siguiente", [amb, d.tipo, n]);
      return { ok: true };
    },
    "config:correo": (d) => {
      const c: ConfigCorreo = { servidor: String(d.servidor || "").trim(), puerto: Number(d.puerto) || 465, seguro: d.seguro !== false,
        usuario: String(d.usuario || "").trim(), nombre: String(d.nombre || "").trim(), copia: !!d.copia, automatico: !!d.automatico };
      db.poner("correo", c);
      if (d.clave) correo.guardarClave(String(d.clave));
      return { ok: true };
    },
    "config:correo-probar": (d) => correo.probar(d.para),
    "config:pdf": (d) => { db.poner("pdf", { ...db.leer<Record<string, unknown>>("pdf", {}), nota: String(d.nota || "").slice(0, 600), ...(d.logo !== undefined ? { logo: d.logo } : {}) }); return { ok: true }; },
    "config:respaldo-carpeta": async () => {
      const dir = await ctx.escogerCarpeta("Carpeta para los respaldos (mejor una de Google Drive u OneDrive)");
      if (!dir) return { ok: false };
      return respaldar(db, dir);
    },
    "respaldo:ahora": () => respaldar(db),
    "respaldo:restaurar": async () => {
      const ruta = await ctx.escogerArchivo("Escoja un respaldo (misfacturas-AAAA-MM-DD.db)", [{ name: "Respaldo", extensions: ["db"] }]);
      if (!ruta) return { ok: false };
      const prueba = await Base.abrir(ruta);      // que sea una base de verdad
      prueba.todos("select count(*) from documentos");
      copyFileSync(ARCHIVO(), ARCHIVO() + ".antes-de-restaurar");
      copyFileSync(ruta, ARCHIVO());
      ctx.reiniciar();
      return { ok: true };
    },
    // clientes y servicios
    "clientes:listar": (d) => db.todos("select * from clientes where lower(nombre) like ? or identificacion like ? order by nombre", [`%${String(d.q || "").toLowerCase()}%`, `%${String(d.q || "")}%`]),
    "clientes:guardar": (d) => guardarCliente(d),
    "clientes:borrar": (d) => {
      if (db.uno("select id from documentos where cliente_id = ? limit 1", [d.id])) throw new Error("Ese cliente tiene comprobantes: no se puede borrar.");
      db.ejecutar("delete from clientes where id = ?", [d.id]); return { ok: true };
    },
    "servicios:listar": () => db.todos("select * from servicios where activo = 1 order by nombre"),
    "servicios:guardar": (d) => guardarServicio(d),
    "servicios:borrar": (d) => { db.ejecutar("update servicios set activo = 0 where id = ?", [d.id]); return { ok: true }; },
    "hacienda:cabys": (d) => buscarCabys(String(d.q || "")),
    "hacienda:contribuyente": (d) => buscarContribuyente(String(d.cedula || "")),
    // comprobantes
    "docs:listar": (d) => facturas.listar(String(d.mes), String(d.q || "")),
    "docs:ver": (d) => facturas.documento(Number(d.id)),
    "docs:emitir": (d) => facturas.emitir(d as Borrador),
    "docs:consultar": (d) => facturas.consultarDoc(Number(d.id)),
    "docs:pendientes": () => facturas.procesarPendientes(),
    "docs:nota": (d) => facturas.notaCredito(Number(d.id), String(d.motivo || ""), !!d.error_material),
    "docs:correo": (d) => correo.enviar(Number(d.id), d.para || null),
    "docs:motivo": (d) => motivoRechazo(facturas.xml(Number(d.id), "respuesta")?.xml),
    "docs:pdf": async (d) => {
      const doc = facturas.documento(Number(d.id)) as Record<string, unknown>;
      const destino = join(ctx.temporal, `${doc.clave}.pdf`);
      writeFileSync(destino, facturas.pdf(Number(d.id)));
      const err = await ctx.abrir(destino);
      if (err) throw new Error("No se pudo abrir el PDF: " + err);
      return { ok: true };
    },
    "docs:guardar": async (d) => {
      const doc = facturas.documento(Number(d.id)) as Record<string, unknown>;
      const cual = String(d.cual);
      const nombre = cual === "pdf" ? `${doc.clave}.pdf` : cual === "respuesta" ? `${doc.clave}-respuesta.xml` : `${doc.clave}.xml`;
      const destino = await ctx.guardarComo(join(ctx.documentos, nombre));
      if (!destino) return { ok: false };
      if (cual === "pdf") writeFileSync(destino, facturas.pdf(Number(d.id)));
      else {
        const x = facturas.xml(Number(d.id), cual === "respuesta" ? "respuesta" : "firmado")?.xml;
        if (!x) throw new Error("Todavía no hay respuesta de Hacienda.");
        writeFileSync(destino, x);
      }
      return { ok: true };
    },
    // facturas que le llegan (gastos)
    "gastos:subir": async () => {
      const rutas = await ctx.escogerArchivos("XML de las facturas de sus proveedores", [{ name: "XML de factura", extensions: ["xml"] }]);
      let nuevos = 0, repetidos = 0; const malos: string[] = [];
      for (const ruta of rutas.slice(0, 200)) {
        const nombre = ruta.split(/[\\/]/).pop();
        try {
          const r = recibidos.agregar(readFileSync(ruta, "utf8").replace(/^\uFEFF/, ""));
          if (r.repetido) repetidos++; else nuevos++;
        } catch (e) { malos.push(`${nombre}: ${(e as Error).message}`); }
      }
      return { escogidos: rutas.length, nuevos, repetidos, malos };
    },
    "gastos:listar": (d) => recibidos.listar(String(d.mes), String(d.q || "")),
    "gastos:ver": (d) => recibidos.ver(Number(d.id)),
    "gastos:contestar": (d) => recibidos.contestar(Number(d.id), {
      mensaje: (["1", "2", "3"].includes(String(d.mensaje)) ? String(d.mensaje) : "1") as "1" | "2" | "3",
      detalle: d.detalle ? String(d.detalle).slice(0, 160) : null, condicion: d.condicion ? String(d.condicion) : null,
      acreditar: d.acreditar == null || d.acreditar === "" ? null : Number(d.acreditar),
    }),
    "gastos:consultar": (d) => recibidos.consultar(Number(d.id)),
    "gastos:pendientes": () => recibidos.procesarPendientes(),
    "gastos:borrar": (d) => { recibidos.borrar(Number(d.id)); return { ok: true }; },
    "gastos:motivo": (d) => motivoRechazo(recibidos.xml(Number(d.id), "respuesta")?.xml),
    "gastos:guardar": async (d) => {
      const cual = (["factura", "mensaje", "respuesta"].includes(String(d.cual)) ? String(d.cual) : "factura") as "factura" | "mensaje" | "respuesta";
      const x = recibidos.xml(Number(d.id), cual);
      if (!x?.xml) throw new Error(cual === "respuesta" ? "Todavía no hay respuesta de Hacienda." : "Todavía no se ha contestado.");
      const destino = await ctx.guardarComo(join(ctx.documentos, `${x.clave}${cual === "factura" ? "" : "-" + cual}.xml`));
      if (!destino) return { ok: false };
      writeFileSync(destino, x.xml);
      return { ok: true };
    },
    "reportes:mes": (d) => ({ ...facturas.reporteMes(String(d.mes)), gastos: recibidos.reporteMes(String(d.mes)) }),
    "reportes:exportar": async (d) => {
      const dir = await ctx.escogerCarpeta("¿En qué carpeta guardo los comprobantes del mes?");
      if (!dir) return { ok: false };
      const x = exportarMes(facturas, db, String(d.mes), dir);
      void ctx.abrir(x.carpeta);
      return x;
    },
  };
  return h;

  function guardarCliente(d: Record<string, unknown>) { return guardarClienteEn(db, d); }
  function guardarServicio(d: Record<string, unknown>) { return guardarServicioEn(db, d); }
}

// atiende un pedido: { ok, datos } o { ok: false, error }
export async function atender(h: Record<string, Manejador>, canal: string, datos: unknown) {
  const fn = h[canal];
  if (!fn) return { ok: false, error: "Pedido desconocido: " + canal };
  try { return { ok: true, datos: await fn((datos || {}) as Record<string, unknown>) }; }
  catch (e) { return { ok: false, error: String((e as Error)?.message || e) }; }
}

function texto(v: unknown, max: number) { return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max); }
function limpiarEmisor(d: Record<string, unknown>) {
  const tipo = String(d.tipo_id || "01");
  return {
    tipo_id: tipo, identificacion: tipo === "02" ? String(d.identificacion || "").toUpperCase().replace(/[^0-9A-Z]/g, "") : String(d.identificacion || "").replace(/\D/g, ""),
    nombre: texto(d.nombre, 100), nombre_comercial: texto(d.nombre_comercial, 80) || null,
    actividad: texto(d.actividad, 7), provincia: texto(d.provincia, 1), canton: texto(d.canton, 2).padStart(2, "0"), distrito: texto(d.distrito, 2).padStart(2, "0"),
    otras_senas: texto(d.otras_senas, 250), telefono: String(d.telefono || "").replace(/\D/g, "").slice(0, 20) || null, correo: texto(d.correo, 160),
    sucursal: String(d.sucursal || "001").replace(/\D/g, "").padStart(3, "0").slice(-3), terminal: String(d.terminal || "00001").replace(/\D/g, "").padStart(5, "0").slice(-5),
  };
}
function guardarClienteEn(db: Base, d: Record<string, unknown>) {
  const tipo = String(d.tipo_id || "01");
  const id = tipo === "02" ? String(d.identificacion || "").toUpperCase().replace(/[^0-9A-Z]/g, "") : String(d.identificacion || "").replace(/\D/g, "");
  const nombre = texto(d.nombre, 100);
  if (nombre.length < 2) throw new Error("Escriba el nombre del cliente.");
  if (id && !/^[0-9A-Z]{9,12}$/.test(id)) throw new Error("La identificación lleva de 9 a 12 caracteres.");
  const correoC = texto(d.correo, 160);
  if (correoC && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correoC)) throw new Error("Revise el correo.");
  const v = [tipo, id || null, nombre, correoC || null, String(d.telefono || "").replace(/\D/g, "") || null, texto(d.actividad, 7) || null, texto(d.notas, 300) || null];
  if (d.id) { db.ejecutar("update clientes set tipo_id = ?, identificacion = ?, nombre = ?, correo = ?, telefono = ?, actividad = ?, notas = ? where id = ?", [...v, d.id]); return { id: d.id }; }
  if (id && db.uno("select id from clientes where identificacion = ?", [id])) throw new Error("Ya hay un cliente con esa identificación.");
  return { id: db.ejecutar("insert into clientes (tipo_id, identificacion, nombre, correo, telefono, actividad, notas) values (?, ?, ?, ?, ?, ?, ?)", v) };
}
function guardarServicioEn(db: Base, d: Record<string, unknown>) {
  const nombre = texto(d.nombre, 200), cabys = String(d.cabys || "").replace(/\D/g, "");
  if (nombre.length < 2) throw new Error("Escriba el nombre del servicio.");
  if (!/^\d{13}$/.test(cabys)) throw new Error("El código CABYS son 13 números (búsquelo con la lupa).");
  if (TARIFAS[String(d.iva_codigo)] === undefined) throw new Error("Escoja la tarifa de IVA.");
  const precio = Math.max(0, Math.round(Number(d.precio || 0) * 100) / 100);
  const v = [nombre, cabys, precio, String(d.iva_codigo), d.es_servicio === false ? 0 : 1];
  if (d.id) { db.ejecutar("update servicios set nombre = ?, cabys = ?, precio = ?, iva_codigo = ?, es_servicio = ? where id = ?", [...v, d.id]); return { id: d.id }; }
  return { id: db.ejecutar("insert into servicios (nombre, cabys, precio, iva_codigo, es_servicio) values (?, ?, ?, ?, ?)", v) };
}

