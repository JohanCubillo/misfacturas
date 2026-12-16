// =====================================================================
//  Mis Facturas: el programa (Electron). Abre la ventana y atiende lo que
//  pide la pantalla (ui/) por medio de "mf:*" (ver preload.ts).
// =====================================================================
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, Menu } from "electron";
import { join } from "node:path";
import { mkdtempSync, readFileSync } from "node:fs";
import { Base } from "./db.ts";
import { Facturas, type Cofre } from "./facturas.ts";
import { Correo } from "./correo.ts";
import { respaldoDelDia } from "./respaldo.ts";
import { crearManejadores, atender } from "./manejadores.ts";
import { Recibidos, leerXmlRecibido } from "./recibidos.ts";
import { armarComprobante, armarMensajeReceptor, validarSinFirma, firmar } from "../motor/comprobante.ts";
import { pdfComprobante } from "../motor/pdf.ts";

// "Mis Facturas.exe --autoprueba=<llave.p12>": revisa que todo arranque en Windows (lo corre GitHub al armar el instalador)
const AUTO = process.argv.find((a) => a.startsWith("--autoprueba"));
if (!AUTO && !app.requestSingleInstanceLock()) app.quit();

// lo secreto se cifra con la cuenta de Windows del usuario (DPAPI): otra cuenta u otra compu no lo puede leer
const cofre: Cofre = {
  cifrar(b) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows no permite cifrar en esta cuenta.");
    return safeStorage.encryptString(Buffer.from(b).toString("base64")).toString("base64");
  },
  descifrar(s) {
    return new Uint8Array(Buffer.from(safeStorage.decryptString(Buffer.from(s, "base64")), "base64"));
  },
};

let db: Base, facturas: Facturas, correo: Correo, recibidos: Recibidos, ventana: BrowserWindow | null = null;
const ARCHIVO = () => join(app.getPath("userData"), "misfacturas.db");

async function iniciar() {
  db = await Base.abrir(ARCHIVO());
  facturas = new Facturas(db, cofre, undefined, (id) => correo.alAceptar(id));
  correo = new Correo(db, cofre, facturas);
  recibidos = new Recibidos(db, facturas);
  const h = crearManejadores({
    db, facturas, correo, recibidos, version: app.getVersion(), archivo: ARCHIVO(), temporal: app.getPath("temp"), documentos: app.getPath("documents"),
    escogerArchivo: async (title, filters) => { const r = await dialog.showOpenDialog(ventana!, { title, filters, properties: ["openFile"] }); return r.canceled ? null : r.filePaths[0] || null; },
    escogerArchivos: async (title, filters) => { const r = await dialog.showOpenDialog(ventana!, { title, filters, properties: ["openFile", "multiSelections"] }); return r.canceled ? [] : r.filePaths; },
    escogerCarpeta: async (title) => { const r = await dialog.showOpenDialog(ventana!, { title, properties: ["openDirectory", "createDirectory"] }); return r.canceled ? null : r.filePaths[0] || null; },
    guardarComo: async (defaultPath) => { const r = await dialog.showSaveDialog(ventana!, { defaultPath }); return r.canceled ? null : r.filePath || null; },
    abrir: (ruta) => shell.openPath(ruta),
    reiniciar: () => { app.relaunch(); app.exit(0); },
  });
  for (const canal of Object.keys(h)) ipcMain.handle("mf:" + canal, (_e, datos) => atender(h, canal, datos));
  crearVentana();                                  // después de los manejadores: la pantalla pide "inicio" al cargar
  // al abrir y cada 5 minutos: lo pendiente con Hacienda y el respaldo del día
  const tarea = async () => {
    try { if (await facturas.procesarPendientes()) ventana?.webContents.send("mf:cambio"); } catch (e) { console.warn(e); }
    try { if (await recibidos.procesarPendientes()) ventana?.webContents.send("mf:cambio"); } catch (e) { console.warn(e); }
    respaldoDelDia(db);
  };
  setTimeout(tarea, 4000);
  setInterval(tarea, 5 * 60e3);
}

function crearVentana() {
  ventana = new BrowserWindow({
    width: 1280, height: 860, minWidth: 980, minHeight: 640, title: "Mis Facturas", show: false,
    icon: join(app.getAppPath(), "build", "icon.png"),
    webPreferences: { preload: join(app.getAppPath(), "dist", "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  ventana.loadFile(join(app.getAppPath(), "ui", "index.html"));
  ventana.once("ready-to-show", () => ventana?.show());
  // enlaces externos al navegador; nada más se abre dentro del programa
  ventana.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  ventana.webContents.on("will-navigate", (e) => e.preventDefault());
}

async function autoprueba(llave: string) {
  const paso = (t: string) => console.log("autoprueba:", t);
  try {
    const dir = mkdtempSync(join(app.getPath("temp"), "mf-auto-"));
    const b = await Base.abrir(join(dir, "auto.db"));
    b.poner("prueba", { ok: 1 });
    if ((await Base.abrir(join(dir, "auto.db"))).leer<{ ok?: number }>("prueba", {}).ok !== 1) throw new Error("la base no quedó guardada");
    paso("base de datos (sql.js) ✓");
    if (new TextDecoder().decode(cofre.descifrar(cofre.cifrar(new TextEncoder().encode("secreto")))) !== "secreto") throw new Error("cifrado");
    paso("cifrado de Windows ✓");
    const emisor = { tipo_id: "01", identificacion: "702690236", nombre: "PRUEBA DEL PROGRAMA", actividad: "6201.0", provincia: "7", canton: "02", distrito: "05",
      otras_senas: "Prueba de arranque", correo: "prueba@ejemplo.com", sucursal: "001", terminal: "00001", proveedor_sistemas: "702690236" };
    const c = armarComprobante({ tipo: "04", numero: 1, emisor, lineas: [{ cabys: "8314100000000", detalle: "Prueba", cantidad: 1, precio: 113, iva_codigo: "08", servicio: true }] });
    await validarSinFirma(c.xml);
    paso("comprobante 4.4 y esquema ✓");
    const firmado = await firmar(c.xml, new Uint8Array(readFileSync(llave)), "1234");
    if (!/Signature/.test(firmado)) throw new Error("no quedó firmado");
    paso("firma XAdES ✓");
    if (pdfComprobante({ tipo: "04", datos: c.doc, ambiente: "pruebas", estado: "aceptado" }).length < 1000) throw new Error("PDF");
    paso("PDF ✓");
    if (leerXmlRecibido(c.xml).clave !== c.clave) throw new Error("no se leyó el XML");
    const m = armarMensajeReceptor({ numero: 1, emisor, mensaje: "1", recibido: { clave: c.clave, emisor_id: "3101999888", fecha_emision: c.fechaEmision, total: 113, impuesto: 13 } });
    if (!/MensajeReceptor/.test(await firmar(m.xml, new Uint8Array(readFileSync(llave)), "1234"))) throw new Error("mensaje de receptor");
    paso("gastos: leer XML y mensaje de receptor ✓");
    app.exit(0);
  } catch (e) {
    console.error("autoprueba FALLÓ:", e);
    app.exit(1);
  }
}

app.on("second-instance", () => { if (ventana) { if (ventana.isMinimized()) ventana.restore(); ventana.focus(); } });
if (AUTO) app.whenReady().then(() => autoprueba(AUTO.split("=")[1] || ""));
else app.whenReady().then(iniciar).catch((e) => { dialog.showErrorBox("Mis Facturas", "No se pudo abrir: " + String(e?.message || e)); app.quit(); });
app.on("window-all-closed", () => { try { db?.cerrar(); } catch { /* nada */ } app.quit(); });
