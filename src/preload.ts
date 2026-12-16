// Lo único que la pantalla puede pedirle al programa: mf.pedir("canal", datos) → { ok, datos | error }
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mf", {
  pedir: (canal: string, datos?: unknown) => ipcRenderer.invoke("mf:" + canal, datos ?? {}),
  alCambiar: (fn: () => void) => { ipcRenderer.on("mf:cambio", () => fn()); },
});
