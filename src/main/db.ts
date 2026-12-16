// =====================================================================
//  La base de datos: un solo archivo SQLite en la compu (misfacturas.db).
//  Se usa sql.js (SQLite hecho WebAssembly): no hay que compilar nada para Windows.
//  Toda la base vive en memoria y se guarda al archivo después de cada cambio,
//  escribiendo primero un archivo temporal y renombrándolo (si se va la luz a media
//  escritura, queda la versión anterior completa).
// =====================================================================
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";

type SqlJs = { Database: new (data?: Uint8Array) => BaseSql };
export type BaseSql = {
  run(sql: string, params?: unknown[]): void;
  exec(sql: string): { columns: string[]; values: unknown[][] }[];
  prepare(sql: string): {
    bind(p?: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void;
  };
  export(): Uint8Array;
  close(): void;
};
export type Fila = Record<string, unknown>;

const ESQUEMA = [
  // 1: lo básico
  `create table if not exists config (clave text primary key, valor text);
   create table if not exists clientes (
     id integer primary key autoincrement,
     tipo_id text, identificacion text, nombre text not null, correo text, telefono text,
     actividad text, notas text, creado text default (datetime('now')));
   create table if not exists servicios (
     id integer primary key autoincrement,
     nombre text not null, cabys text not null, precio real not null default 0,
     iva_codigo text not null default '08', unidad text, es_servicio integer not null default 1,
     activo integer not null default 1);
   create table if not exists consecutivos (ambiente text not null, tipo text not null, siguiente integer not null default 1,
     primary key (ambiente, tipo));
   create table if not exists documentos (
     id integer primary key autoincrement,
     ambiente text not null, tipo text not null, numero integer not null,
     clave text not null unique, consecutivo text not null,
     fecha_emision text not null, cliente_id integer, cliente_nombre text,
     datos text not null, xml_firmado text not null,
     estado text not null default 'firmado',
     motivo text, respuesta_xml text, total real not null default 0, impuesto real not null default 0,
     referencia_id integer, reemplaza_id integer, nota text,
     correo_estado text, correo_detalle text, intentos integer not null default 0,
     creado text default (datetime('now')), actualizado text default (datetime('now')));
   create index if not exists documentos_fecha on documentos (fecha_emision);`,
  // 2: facturas que le llegan (gastos) y la respuesta (mensaje de receptor) a Hacienda
  `create table if not exists recibidos (
     id integer primary key autoincrement,
     clave text not null unique, tipo_doc text not null, consecutivo_doc text, fecha_emision text not null,
     emisor_nombre text, emisor_tipo text, emisor_id text, emisor_correo text, receptor_id text,
     moneda text not null default 'CRC', tipo_cambio real not null default 1, total real not null default 0, impuesto real not null default 0,
     lineas text, xml text not null,
     ambiente text, mensaje text, detalle_mensaje text, condicion_impuesto text, impuesto_acreditar real, gasto_aplicable real,
     consecutivo text, fecha_respuesta text, xml_firmado text, respuesta_xml text,
     estado text not null default 'nuevo', motivo text, intentos integer not null default 0,
     creado text default (datetime('now')), actualizado text default (datetime('now')));
   create index if not exists recibidos_fecha on recibidos (fecha_emision);`,
];

let SQL: SqlJs | null = null;

// sql.js trae su .wasm; en el programa empacado se busca fuera del asar
async function cargarSqlJs(): Promise<SqlJs> {
  if (SQL) return SQL;
  const req = createRequire(import.meta.url);
  const init = req("sql.js") as (op: { locateFile: (f: string) => string }) => Promise<SqlJs>;
  const ruta = req.resolve("sql.js/dist/sql-wasm.wasm").replace("app.asar", "app.asar.unpacked");
  SQL = await init({ locateFile: () => ruta });
  return SQL;
}

export class Base {
  private db: BaseSql;
  archivo: string | null;
  private constructor(db: BaseSql, archivo: string | null) { this.db = db; this.archivo = archivo; }

  static async abrir(archivo: string | null): Promise<Base> {
    const sql = await cargarSqlJs();
    const datos = archivo && existsSync(archivo) ? new Uint8Array(readFileSync(archivo)) : undefined;
    const b = new Base(new sql.Database(datos), archivo);
    b.migrar();
    return b;
  }

  private migrar() {
    this.db.run("create table if not exists version (n integer)");
    const v = Number(this.uno("select max(n) as n from version")?.n || 0);
    for (let i = v; i < ESQUEMA.length; i++) {
      this.db.exec("begin");
      try {
        this.db.exec(ESQUEMA[i]);
        this.db.run("insert into version (n) values (?)", [i + 1]);
        this.db.exec("commit");
      } catch (e) { this.db.exec("rollback"); throw e; }
    }
    if (v < ESQUEMA.length) this.guardar();
  }

  todos(sql: string, params: unknown[] = []): Fila[] {
    const st = this.db.prepare(sql);
    try {
      st.bind(params as never);
      const out: Fila[] = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally { st.free(); }
  }
  uno(sql: string, params: unknown[] = []): Fila | null { return this.todos(sql, params)[0] ?? null; }

  // cambia y guarda al archivo
  ejecutar(sql: string, params: unknown[] = []): number {
    this.db.run(sql, params as never);
    const id = Number(this.uno("select last_insert_rowid() as id")?.id || 0);
    this.guardar();
    return id;
  }

  // varias cosas juntas: o todas o ninguna
  transaccion<T>(fn: () => T): T {
    this.db.exec("begin");
    try {
      const r = fn();
      this.db.exec("commit");
      this.guardar();
      return r;
    } catch (e) { this.db.exec("rollback"); throw e; }
  }
  // dentro de una transacción (sin guardar a cada paso)
  correr(sql: string, params: unknown[] = []): number {
    this.db.run(sql, params as never);
    return Number(this.uno("select last_insert_rowid() as id")?.id || 0);
  }

  guardar() {
    if (!this.archivo) return;
    mkdirSync(dirname(this.archivo), { recursive: true });
    const tmp = this.archivo + ".tmp";
    writeFileSync(tmp, this.db.export());
    renameSync(tmp, this.archivo);
  }
  bytes(): Uint8Array { return this.db.export(); }

  // ---------- configuración (JSON) ----------
  leer<T = unknown>(clave: string, porDefecto: T): T {
    const f = this.uno("select valor from config where clave = ?", [clave]);
    if (!f || f.valor == null) return porDefecto;
    try { return JSON.parse(String(f.valor)) as T; } catch { return porDefecto; }
  }
  poner(clave: string, valor: unknown) {
    this.ejecutar("insert into config (clave, valor) values (?, ?) on conflict(clave) do update set valor = excluded.valor", [clave, JSON.stringify(valor)]);
  }

  // siguiente consecutivo de un tipo de comprobante (cada ambiente lleva los suyos); se usa dentro de una transacción
  tomarConsecutivo(ambiente: string, tipo: string): number {
    const f = this.uno("select siguiente from consecutivos where ambiente = ? and tipo = ?", [ambiente, tipo]);
    const n = f ? Number(f.siguiente) : 1;
    this.correr("insert into consecutivos (ambiente, tipo, siguiente) values (?, ?, ?) on conflict(ambiente, tipo) do update set siguiente = excluded.siguiente",
      [ambiente, tipo, n + 1]);
    return n;
  }

  cerrar() { this.guardar(); this.db.close(); }
}
