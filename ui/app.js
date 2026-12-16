// =====================================================================
//  Mis Facturas · la pantalla. Todo lo pide al programa con mf.pedir().
// =====================================================================
"use strict";
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => "₡" + Number(n || 0).toLocaleString("es-CR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const r2 = (n) => Math.round(Number(n) * 100) / 100;
  const hoyCR = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
  const fechaCorta = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("es-CR", { timeZone: "America/Costa_Rica", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const TIPOS = { "01": "Factura", "03": "Nota de crédito", "04": "Tiquete" };
  const ESTADOS = { aceptado: ["Aceptado", "ok"], rechazado: ["Rechazado", "mal"], error: ["Error", "mal"], pendiente: ["Sin enviar", "esp"],
    firmado: ["Sin enviar", "esp"], enviado: ["Esperando", "esp"], procesando: ["Esperando", "esp"] };
  let INI = {}, TARIFAS = [], CLIENTES = [], SERVICIOS = [];

  async function pedir(canal, datos) {
    const r = await window.mf.pedir(canal, datos);
    if (!r.ok) throw new Error(r.error);
    return r.datos;
  }
  function toast(t, mal = false) {
    const el = $("#toast");
    el.textContent = t; el.className = "toast" + (mal ? " toast--mal" : ""); el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), mal ? 7000 : 3500);
  }
  async function ocupado(texto, fn) {
    $("#ocupadoTxt").textContent = texto; $("#ocupado").hidden = false;
    try { return await fn(); } finally { $("#ocupado").hidden = true; }
  }
  function preguntar(titulo, html, si = "Sí") {
    return new Promise((res) => {
      const d = $("#dPregunta");
      $("#pqTitulo").textContent = titulo; $("#pqTexto").innerHTML = html; $("#pqSi").textContent = si;
      $("#pqSi").onclick = () => { d.close(); res(true); };
      $("#pqNo").onclick = () => { d.close(); res(false); };
      d.oncancel = () => res(false);
      d.showModal();
    });
  }
  document.addEventListener("click", (e) => { const c = e.target.closest("[data-cerrar]"); if (c) c.closest("dialog").close(); });
  const opcionesIva = (sel) => TARIFAS.map((t) => `<option value="${t.codigo}"${t.codigo === sel ? " selected" : ""}>${esc(t.nombre)}</option>`).join("");
  const tarifaDe = (codigo) => (TARIFAS.find((t) => t.codigo === codigo) || { tarifa: 0 }).tarifa;

  // ---------- navegación ----------
  function ir(vista) {
    $$(".vista").forEach((v) => (v.hidden = v.id !== "v-" + vista));
    $$("#menu [data-ir]").forEach((b) => b.classList.toggle("activo", b.dataset.ir === vista));
    if (vista === "facturas") cargarDocs();
    if (vista === "gastos") cargarGastos();
    if (vista === "clientes") cargarClientes();
    if (vista === "servicios") cargarServicios();
    if (vista === "reportes") cargarReporte();
    if (vista === "config") cargarConfig();
    if (vista === "nueva") prepararNueva();
  }
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-ir]"); if (b) ir(b.dataset.ir); });

  async function refrescarInicio() {
    INI = await pedir("inicio");
    TARIFAS = INI.tarifas;
    $("#version").textContent = "Versión " + INI.version;
    $("#verAmb").textContent = INI.ambiente === "produccion" ? "Producción" : "Pruebas";
    $("#verAmb").className = INI.ambiente === "produccion" ? "amb-prod" : "amb-pru";
    $("#avisoPruebas").hidden = INI.ambiente === "produccion";
    const f = $("#avisoFalta");
    f.hidden = !INI.falta.length;
    f.innerHTML = INI.falta.length ? `Para facturar falta: ${INI.falta.map(esc).join(" · ")}. <button class="enlace" data-ir="config">Ir a Configuración</button>` : "";
    $$(".sel-iva").forEach((s) => { const v = s.value || "08"; s.innerHTML = opcionesIva(v); });
  }

  // =========================================================
  //  COMPROBANTES
  // =========================================================
  $("#fMes").value = hoyCR().slice(0, 7);
  $("#rMes").value = hoyCR().slice(0, 7);
  let DOCS = [];
  async function cargarDocs() {
    try { DOCS = await pedir("docs:listar", { mes: $("#fMes").value, q: $("#fBuscar").value }); } catch (e) { return toast(e.message, true); }
    const tb = $("#tablaDocs tbody");
    tb.innerHTML = DOCS.map((d) => {
      const [et, cl] = ESTADOS[d.estado] || [d.estado, "esp"];
      const extra = d.nota_id ? ' <span class="etq">anulada</span>' : d.reemplazo_id ? ' <span class="etq">reemplazada</span>' : "";
      return `<tr data-id="${d.id}" class="${d.tipo === "03" ? "fila-nc" : ""}">
        <td>${esc(fechaCorta(d.fecha_emision))}</td>
        <td><b>${esc(TIPOS[d.tipo] || d.tipo)}</b> ${Number(d.numero)}${d.ambiente !== "produccion" ? ' <span class="etq etq--pru">pruebas</span>' : ""}</td>
        <td>${esc(d.cliente_nombre || "")}</td>
        <td class="num">${d.tipo === "03" ? "−" : ""}${fmt(d.total)}</td>
        <td><span class="estado estado--${cl}">${et}</span>${extra}</td>
        <td>${d.correo_estado === "enviado" ? "✓ enviado" : d.correo_estado === "error" ? '<span class="rojo">falló</span>' : ""}</td></tr>`;
    }).join("");
    $("#fVacio").hidden = DOCS.length > 0;
    const ok = DOCS.filter((d) => d.estado === "aceptado" && d.ambiente === INI.ambiente);
    const ventas = ok.filter((d) => d.tipo !== "03").reduce((a, d) => a + d.total, 0), notas = ok.filter((d) => d.tipo === "03").reduce((a, d) => a + d.total, 0);
    const esperando = DOCS.filter((d) => ["pendiente", "firmado", "enviado", "procesando"].includes(d.estado)).length;
    $("#fCifras").innerHTML = `<div><small>Facturado (aceptado)</small><b>${fmt(ventas - notas)}</b></div>
      <div><small>Comprobantes</small><b>${ok.filter((d) => d.tipo !== "03").length}</b></div>
      <div><small>Esperando a Hacienda</small><b>${esperando}</b></div>`;
  }
  $("#fMes").addEventListener("change", cargarDocs);
  $("#fBuscar").addEventListener("input", () => { clearTimeout(cargarDocs.t); cargarDocs.t = setTimeout(cargarDocs, 250); });
  $("#btnPendientes").addEventListener("click", async () => {
    try { const n = await ocupado("Revisando con Hacienda…", () => pedir("docs:pendientes")); toast(n ? `Se revisaron ${n}.` : "No hay nada pendiente."); cargarDocs(); }
    catch (e) { toast(e.message, true); }
  });
  $("#tablaDocs").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-id]"); if (tr) verDoc(Number(tr.dataset.id)); });

  async function verDoc(id) {
    let d;
    try { d = await pedir("docs:ver", { id }); } catch (e) { return toast(e.message, true); }
    const x = d.datos, rc = x.receptor || {}, [et, cl] = ESTADOS[d.estado] || [d.estado, "esp"];
    $("#dTitulo").textContent = `${TIPOS[d.tipo]} ${Number(d.numero)}`;
    const lineas = (x.detalleServicio || []).map((l) => `<tr><td>${esc(l.detalle)}<br><small>CABYS ${esc(l.codigoCabys)}</small></td><td class="num">${Number(l.cantidad)}</td><td class="num">${fmt(l.montoTotalLinea)}</td></tr>`).join("");
    $("#dCuerpo").innerHTML = `
      <p><span class="estado estado--${cl}">${et}</span> ${d.ambiente !== "produccion" ? '<span class="etq etq--pru">ambiente de pruebas</span>' : ""}</p>
      ${d.motivo ? `<pre class="motivo">${esc(d.motivo)}</pre>` : ""}
      <dl class="datos">
        <dt>Cliente</dt><dd>${esc(rc.nombre || "Cliente de contado")}${rc.identificacion ? " · " + esc(rc.identificacion.numero) : ""}${rc.correoElectronico ? " · " + esc(rc.correoElectronico) : ""}</dd>
        <dt>Fecha</dt><dd>${esc(fechaCorta(d.fecha_emision))}</dd>
        <dt>Consecutivo</dt><dd>${esc(d.consecutivo)}</dd>
        <dt>Clave</dt><dd class="mono">${esc(d.clave)}</dd>
        ${d.correo_estado ? `<dt>Correo</dt><dd>${d.correo_estado === "enviado" ? "Enviado a " + esc(d.correo_detalle) : '<span class="rojo">' + esc(d.correo_detalle) + "</span>"}</dd>` : ""}
        ${d.nota ? `<dt>Nota</dt><dd>${esc(d.nota)}</dd>` : ""}
      </dl>
      <table class="tabla tabla--chica"><thead><tr><th>Detalle</th><th class="num">Cant.</th><th class="num">Total</th></tr></thead><tbody>${lineas}</tbody>
      <tfoot><tr><td colspan="2">IVA</td><td class="num">${fmt(d.impuesto)}</td></tr><tr><th colspan="2">Total</th><th class="num">${fmt(d.total)}</th></tr></tfoot></table>`;
    const b = [];
    b.push(`<button class="btn btn--linea" data-a="pdf">Ver PDF</button>`);
    b.push(`<button class="btn btn--linea" data-a="guardar">Guardar archivos…</button>`);
    if (d.estado === "aceptado") b.push(`<button class="btn btn--linea" data-a="correo">Enviar por correo</button>`);
    if (["enviado", "procesando", "pendiente", "firmado", "error"].includes(d.estado)) b.push(`<button class="btn" data-a="consultar">Consultar a Hacienda</button>`);
    if (d.estado === "aceptado" && d.tipo !== "03" && !d.nota_id) b.push(`<button class="btn btn--peligro" data-a="nota">Anular con nota de crédito</button>`);
    if (d.estado === "rechazado" && d.tipo !== "03") b.push(`<button class="btn" data-a="reemplazar">Corregir y volver a emitir</button>`);
    $("#dAcc").innerHTML = b.join("");
    $("#dAcc").onclick = async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (!a) return;
      try {
        if (a === "pdf") await pedir("docs:pdf", { id });
        if (a === "guardar") {
          const cual = await elegirArchivo(d);
          if (cual) await pedir("docs:guardar", { id, cual });
        }
        if (a === "correo") {
          if (!(await preguntar("Enviar por correo", `<label>Correo<input id="correoPara" type="email" value="${esc(rc.correoElectronico || "")}" /></label>
            <p class="ayuda">Va con el PDF, el XML firmado y la respuesta de Hacienda.</p>`, "Enviar"))) return;
          const para = $("#correoPara").value.trim();
          if (!para) return;
          await ocupado("Enviando el correo…", () => pedir("docs:correo", { id, para }));
          toast("Correo enviado a " + para);
          verDoc(id); cargarDocs();
        }
        if (a === "consultar") { await ocupado("Consultando a Hacienda…", () => pedir("docs:consultar", { id })); verDoc(id); cargarDocs(); }
        if (a === "nota") anular(d);
        if (a === "reemplazar") { $("#dDoc").close(); reemplazar(d); }
      } catch (er) { toast(er.message, true); }
    };
    if (!$("#dDoc").open) $("#dDoc").showModal();
  }
  async function elegirArchivo(d) {
    const ops = [["pdf", "PDF"], ["xml", "XML firmado"], ...(d.tiene_respuesta ? [["respuesta", "Respuesta de Hacienda (XML)"]] : [])];
    const html = ops.map(([v, t], i) => `<label class="check"><input type="radio" name="cualArch" value="${v}"${i === 0 ? " checked" : ""}/> ${t}</label>`).join("");
    if (!(await preguntar("¿Qué archivo guarda?", html, "Guardar…"))) return null;
    return $("input[name=cualArch]:checked")?.value || "pdf";
  }
  async function anular(d) {
    const otroMes = String(d.fecha_emision).slice(0, 7) < hoyCR().slice(0, 7);
    const html = `<p>Se emite una nota de crédito que anula la ${esc(TIPOS[d.tipo].toLowerCase())} ${Number(d.numero)} completa (${fmt(d.total)}).</p>
      <label>Motivo<input id="ncMotivo" maxlength="180" placeholder="Ej.: se facturó por error" /></label>
      ${otroMes ? `<label class="check"><input type="checkbox" id="ncError" /> Es por un <b>error material</b> en esa factura (de un mes anterior)</label>
        <p class="ayuda">Desde noviembre 2026, Hacienda pide marcarlo así (código 13) cuando se corrige un error evidente de un mes ya cerrado; el efecto va a ese mes. Para cancelaciones o descuentos normales, déjelo sin marcar. Si tiene duda, pregúntele a su contador.</p>` : ""}`;
    if (!(await preguntar("Anular con nota de crédito", html, "Emitir nota de crédito"))) return;
    const motivo = $("#ncMotivo").value.trim();
    if (motivo.length < 3) return toast("Escriba el motivo.", true);
    try {
      const nc = await ocupado("Firmando y enviando a Hacienda…", () => pedir("docs:nota", { id: d.id, motivo, error_material: !!$("#ncError")?.checked }));
      toast(`Nota de crédito ${Number(nc.numero)}: ${(ESTADOS[nc.estado] || [nc.estado])[0]}`);
      cargarDocs(); verDoc(nc.id);
    } catch (e) { toast(e.message, true); }
  }

  // =========================================================
  //  GASTOS (facturas que le llegan de proveedores)
  // =========================================================
  const TIPOS_REC = { "01": "Factura", "02": "Nota de débito", "03": "Nota de crédito", "04": "Tiquete", "08": "Factura de compra", "09": "Factura de exportación" };
  const MENSAJES = { "1": "Aceptada", "2": "Aceptada en parte", "3": "Rechazada" };
  const ESTADOS_REC = { nuevo: ["Sin contestar", "mal"], sin_respuesta: ["Tiquete (no se contesta)", "esp"], firmado: ["Sin enviar", "esp"], pendiente: ["Sin enviar", "esp"],
    enviado: ["Esperando", "esp"], procesando: ["Esperando", "esp"], aceptado: ["Hacienda la recibió", "ok"], rechazado: ["Hacienda rechazó la respuesta", "mal"], error: ["Error", "mal"] };
  const CONDICIONES = [["01", "Todo el IVA es crédito (gasto del negocio)"], ["02", "Solo una parte del IVA es crédito"], ["03", "Bienes de capital"],
    ["04", "Gasto corriente que no da crédito"], ["05", "Proporcionalidad"]];
  const monto = (g, n) => (g.moneda && g.moneda !== "CRC" ? esc(g.moneda) + " " + Number(n || 0).toLocaleString("es-CR", { minimumFractionDigits: 2 }) : fmt(n));
  $("#gMes").value = hoyCR().slice(0, 7);
  let GASTOS = [];
  async function cargarGastos() {
    try { GASTOS = await pedir("gastos:listar", { mes: $("#gMes").value, q: $("#gBuscar").value }); } catch (e) { return toast(e.message, true); }
    $("#tablaGastos tbody").innerHTML = GASTOS.map((g) => {
      const [et, cl] = ESTADOS_REC[g.estado] || [g.estado, "esp"];
      const resp = g.mensaje ? `${MENSAJES[g.mensaje]} · ` : "";
      return `<tr data-id="${g.id}" class="${g.tipo_doc === "03" ? "fila-nc" : ""}">
        <td>${esc(fechaCorta(g.fecha_emision))}</td>
        <td><b>${esc(g.emisor_nombre || "")}</b><br><small>${esc(g.emisor_id || "")}</small></td>
        <td>${esc(TIPOS_REC[g.tipo_doc] || g.tipo_doc)} ${Number(String(g.consecutivo_doc || "").slice(10)) || ""}</td>
        <td class="num">${monto(g, g.impuesto)}</td>
        <td class="num">${g.tipo_doc === "03" ? "−" : ""}${monto(g, g.total)}</td>
        <td>${resp}<span class="estado estado--${cl}">${et}</span>${g.ambiente && g.ambiente !== "produccion" ? ' <span class="etq etq--pru">pruebas</span>' : ""}</td></tr>`;
    }).join("");
    $("#gVacio").hidden = GASTOS.length > 0;
    const ok = GASTOS.filter((g) => g.estado === "aceptado" && ["1", "2"].includes(g.mensaje));
    const signo = (g) => (g.tipo_doc === "03" ? -1 : 1) * (Number(g.tipo_cambio) || 1);
    const sinCont = GASTOS.filter((g) => ["nuevo", "rechazado", "error"].includes(g.estado)).length;
    $("#gCifras").innerHTML = `<div><small>Gastos aceptados</small><b>${fmt(ok.reduce((a, g) => a + signo(g) * g.total, 0))}</b></div>
      <div><small>IVA acreditable</small><b>${fmt(ok.reduce((a, g) => a + signo(g) * (g.impuesto_acreditar || 0), 0))}</b></div>
      <div><small>Sin contestar</small><b class="${sinCont ? "rojo" : ""}">${sinCont}</b></div>`;
    contarGastos();
  }
  async function contarGastos() {
    try {
      const r = await pedir("reportes:mes", { mes: hoyCR().slice(0, 7) });
      const n = r.gastos?.sin_contestar || 0;
      $("#globoGastos").hidden = !n; $("#globoGastos").textContent = n || "";
    } catch { /* nada */ }
  }
  $("#gMes").addEventListener("change", cargarGastos);
  $("#gBuscar").addEventListener("input", () => { clearTimeout(cargarGastos.t); cargarGastos.t = setTimeout(cargarGastos, 250); });
  $("#gSubir").addEventListener("click", async () => {
    try {
      const r = await pedir("gastos:subir");
      if (!r.escogidos) return;
      const partes = [];
      if (r.nuevos) partes.push(`${r.nuevos} ${r.nuevos === 1 ? "factura subida" : "facturas subidas"}`);
      if (r.repetidos) partes.push(`${r.repetidos} ya ${r.repetidos === 1 ? "estaba" : "estaban"}`);
      if (partes.length) toast(partes.join(" · "));
      if (r.malos.length) await preguntar("Algunos archivos no se subieron", `<ul class="lista-err">${r.malos.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`, "Entendido");
      cargarGastos();
    } catch (e) { toast(e.message, true); }
  });
  $("#gPendientes").addEventListener("click", async () => {
    try { const n = await ocupado("Revisando con Hacienda…", () => pedir("gastos:pendientes")); toast(n ? `Se revisaron ${n}.` : "No hay nada pendiente."); cargarGastos(); }
    catch (e) { toast(e.message, true); }
  });
  $("#tablaGastos").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-id]"); if (tr) verGasto(Number(tr.dataset.id)); });

  async function verGasto(id) {
    let g;
    try { g = await pedir("gastos:ver", { id }); } catch (e) { return toast(e.message, true); }
    const [et, cl] = ESTADOS_REC[g.estado] || [g.estado, "esp"];
    $("#dTitulo").textContent = `${TIPOS_REC[g.tipo_doc] || "Comprobante"} de ${g.emisor_nombre || "proveedor"}`;
    const lineas = (g.lineas || []).map((l) => `<tr><td>${esc(l.detalle)}${l.cabys ? `<br><small>CABYS ${esc(l.cabys)}</small>` : ""}</td><td class="num">${l.cantidad ?? ""}</td><td class="num">${monto(g, l.monto)}</td></tr>`).join("");
    const cond = CONDICIONES.find((c) => c[0] === g.condicion_impuesto);
    $("#dCuerpo").innerHTML = `
      <p>${g.mensaje ? `<b>${MENSAJES[g.mensaje]}</b> · ` : ""}<span class="estado estado--${cl}">${et}</span>
        ${g.ambiente && g.ambiente !== "produccion" ? '<span class="etq etq--pru">ambiente de pruebas</span>' : ""}</p>
      ${g.motivo ? `<pre class="motivo">${esc(g.motivo)}</pre>` : ""}
      <dl class="datos">
        <dt>Proveedor</dt><dd>${esc(g.emisor_nombre || "")} · ${esc(g.emisor_id || "")}${g.emisor_correo ? " · " + esc(g.emisor_correo) : ""}</dd>
        <dt>Fecha</dt><dd>${esc(fechaCorta(g.fecha_emision))}</dd>
        <dt>Consecutivo</dt><dd>${esc(g.consecutivo_doc || "")}</dd>
        <dt>Clave</dt><dd class="mono">${esc(g.clave)}</dd>
        ${g.moneda && g.moneda !== "CRC" ? `<dt>Moneda</dt><dd>${esc(g.moneda)} · tipo de cambio ${Number(g.tipo_cambio)}</dd>` : ""}
        ${g.detalle_mensaje ? `<dt>Su motivo</dt><dd>${esc(g.detalle_mensaje)}</dd>` : ""}
        ${cond ? `<dt>IVA</dt><dd>${esc(cond[1])} · acredita ${monto(g, g.impuesto_acreditar)}</dd>` : ""}
        ${g.consecutivo ? `<dt>Su respuesta</dt><dd>${esc(g.consecutivo)}</dd>` : ""}
      </dl>
      <table class="tabla tabla--chica"><thead><tr><th>Detalle</th><th class="num">Cant.</th><th class="num">Total</th></tr></thead><tbody>${lineas}</tbody>
      <tfoot><tr><td colspan="2">IVA</td><td class="num">${monto(g, g.impuesto)}</td></tr><tr><th colspan="2">Total</th><th class="num">${monto(g, g.total)}</th></tr></tfoot></table>`;
    const b = [`<button class="btn btn--linea" data-a="guardar">Guardar XML…</button>`];
    if (["nuevo", "sin_respuesta"].includes(g.estado)) b.push(`<button class="btn btn--peligro" data-a="borrar">Quitar</button>`);
    if (["firmado", "pendiente", "error", "enviado", "procesando"].includes(g.estado)) b.push(`<button class="btn" data-a="consultar">Consultar a Hacienda</button>`);
    if (["nuevo", "rechazado"].includes(g.estado) && g.tipo_doc !== "04") b.push(`<button class="btn" data-a="contestar">${g.estado === "nuevo" ? "Aceptar o rechazar…" : "Contestar de nuevo…"}</button>`);
    $("#dAcc").innerHTML = b.join("");
    $("#dAcc").onclick = async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (!a) return;
      try {
        if (a === "guardar") {
          const ops = [["factura", "XML de la factura"], ...(g.consecutivo ? [["mensaje", "Su respuesta firmada (XML)"]] : []), ...(g.tiene_respuesta ? [["respuesta", "Respuesta de Hacienda (XML)"]] : [])];
          const html = ops.map(([v, t], i) => `<label class="check"><input type="radio" name="cualArch" value="${v}"${i === 0 ? " checked" : ""}/> ${t}</label>`).join("");
          if (!(await preguntar("¿Qué archivo guarda?", html, "Guardar…"))) return;
          await pedir("gastos:guardar", { id, cual: $("input[name=cualArch]:checked")?.value || "factura" });
        }
        if (a === "borrar") {
          if (!(await preguntar("Quitar factura", "<p>Se quita de la lista (no se le avisa nada a Hacienda). La puede volver a subir.</p>", "Quitar"))) return;
          await pedir("gastos:borrar", { id }); $("#dDoc").close(); cargarGastos();
        }
        if (a === "consultar") { await ocupado("Consultando a Hacienda…", () => pedir("gastos:consultar", { id })); verGasto(id); cargarGastos(); }
        if (a === "contestar") contestarGasto(g);
      } catch (er) { toast(er.message, true); }
    };
    if (!$("#dDoc").open) $("#dDoc").showModal();
  }

  async function contestarGasto(g) {
    const hayIva = Number(g.impuesto) > 0;
    const html = `<div class="opciones-resp">
        <label class="check"><input type="radio" name="gMsj" value="1" checked /> <span><b>Aceptar</b> · la factura está bien</span></label>
        <label class="check"><input type="radio" name="gMsj" value="2" /> <span><b>Aceptar en parte</b> · algo no cuadra (se le avisa al proveedor)</span></label>
        <label class="check"><input type="radio" name="gMsj" value="3" /> <span><b>Rechazar</b> · no la reconoce o está mal</span></label>
      </div>
      <div id="gIvaCaja" ${hayIva ? "" : "hidden"}>
        <label>¿Qué hace con el IVA (${monto(g, g.impuesto)})?<select id="gCond">${CONDICIONES.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select></label>
        <label id="gAcrCaja" hidden>IVA que se acredita<input id="gAcr" type="number" min="0" step="0.01" max="${Number(g.impuesto)}" /></label>
      </div>
      <label id="gDetCaja" hidden>Motivo (le llega al proveedor)<input id="gDet" maxlength="160" placeholder="Ej.: el monto no corresponde a lo cotizado" /></label>
      <p class="ayuda">Se firma con su llave y se manda a Hacienda. Una vez aceptada por Hacienda no se puede cambiar.</p>`;
    const pq = preguntar("Contestar la factura", html, "Firmar y enviar");
    const ajustar = () => {
      const m = $("input[name=gMsj]:checked").value, c = $("#gCond").value;
      $("#gIvaCaja").hidden = !hayIva || m === "3";
      $("#gAcrCaja").hidden = !(c === "02" || c === "05");
      $("#gDetCaja").hidden = m === "1";
    };
    $("#pqTexto").addEventListener("change", ajustar);
    ajustar();
    if (!(await pq)) return;
    const mensaje = $("input[name=gMsj]:checked").value;
    const datos = { id: g.id, mensaje, detalle: $("#gDet").value.trim(), condicion: $("#gCond").value, acreditar: $("#gAcr").value };
    if (mensaje !== "1" && datos.detalle.length < 3) return toast("Escriba el motivo.", true);
    if (mensaje !== "3" && hayIva && ["02", "05"].includes(datos.condicion) && datos.acreditar === "") return toast("Escriba cuánto IVA se acredita.", true);
    try {
      const r = await ocupado("Firmando y enviando a Hacienda…", () => pedir("gastos:contestar", datos));
      toast(`${MENSAJES[r.mensaje]}: ${(ESTADOS_REC[r.estado] || [r.estado])[0]}`);
      cargarGastos(); verGasto(g.id);
    } catch (e) { toast(e.message, true); }
  }

  // =========================================================
  //  NUEVA FACTURA
  // =========================================================
  const fN = $("#formNueva");
  let N = { cliente: null, lineas: [], reemplaza: null };
  async function prepararNueva() {
    try { [CLIENTES, SERVICIOS] = await Promise.all([pedir("clientes:listar", {}), pedir("servicios:listar")]); } catch (e) { toast(e.message, true); }
    $("#nServicio").innerHTML = `<option value="">+ Agregar un servicio guardado…</option>` + SERVICIOS.map((s) => `<option value="${s.id}">${esc(s.nombre)} · ${fmt(s.precio)}</option>`).join("");
    if (!N.lineas.length) N.lineas.push(lineaVacia());
    pintarNueva();
  }
  const lineaVacia = () => ({ detalle: "", cabys: "", cantidad: 1, precio: 0, iva_codigo: "08" });
  function pintarNueva() {
    const tipo = fN.tipo.value;
    $("#nCliLbl").classList.toggle("opcional", tipo === "04");
    $("#nCliente").value = N.cliente ? N.cliente.nombre : "";
    $("#nCliInfo").textContent = N.cliente ? [N.cliente.identificacion, N.cliente.correo || "sin correo: no se le manda"].filter(Boolean).join(" · ") : tipo === "01" ? "La factura necesita un cliente con identificación." : "Opcional en el tiquete.";
    $("#nLineas tbody").innerHTML = N.lineas.map((l, i) => `<tr data-i="${i}">
      <td><input data-k="detalle" value="${esc(l.detalle)}" maxlength="200" placeholder="Descripción del servicio" /></td>
      <td><div class="combo"><input data-k="cabys" value="${esc(l.cabys)}" maxlength="13" class="mono" /><button type="button" class="btn btn--linea btn--sm" data-cabys-linea="${i}">🔍</button></div></td>
      <td><input data-k="cantidad" type="number" min="0.001" step="any" value="${l.cantidad}" class="num" /></td>
      <td><input data-k="precio" type="number" min="0" step="0.01" value="${l.precio}" class="num" /></td>
      <td><select data-k="iva_codigo">${opcionesIva(l.iva_codigo)}</select></td>
      <td class="num" data-total></td>
      <td><button type="button" class="x" data-quitar="${i}" title="Quitar">×</button></td></tr>`).join("");
    $("#nDiasLbl").hidden = fN.condicion.value !== "credito";
    totales();
  }
  function totales() {
    const conIva = $("#nConIva").checked;
    let base = 0, iva = 0;
    $$("#nLineas tbody tr").forEach((tr, i) => {
      const l = N.lineas[i], t = tarifaDe(l.iva_codigo) / 100, bruto = Number(l.cantidad) * Number(l.precio);
      const b = conIva ? bruto / (1 + t) : bruto;
      base += b; iva += b * t;
      $("[data-total]", tr).textContent = fmt(b * (1 + t));
    });
    $("#nTotales").innerHTML = `<div><small>Subtotal</small><b>${fmt(base)}</b></div><div><small>IVA</small><b>${fmt(iva)}</b></div><div class="total"><small>Total</small><b>${fmt(base + iva)}</b></div>`;
  }
  $("#nLineas").addEventListener("input", (e) => {
    const inp = e.target.closest("[data-k]"); if (!inp) return;
    const i = Number(inp.closest("tr").dataset.i);
    N.lineas[i][inp.dataset.k] = ["cantidad", "precio"].includes(inp.dataset.k) ? Number(inp.value) : inp.value;
    totales();
  });
  $("#nLineas").addEventListener("change", (e) => { if (e.target.matches("select[data-k]")) totales(); });
  $("#nLineas").addEventListener("click", (e) => {
    const q = e.target.closest("[data-quitar]");
    if (q) { N.lineas.splice(Number(q.dataset.quitar), 1); if (!N.lineas.length) N.lineas.push(lineaVacia()); pintarNueva(); }
    const c = e.target.closest("[data-cabys-linea]");
    if (c) buscarCabys((r) => {
      const l = N.lineas[Number(c.dataset.cabysLinea)];
      l.cabys = r.codigo; if (!l.detalle) l.detalle = r.descripcion.slice(0, 200);
      const sug = ivaDeCabys(r.impuesto); if (sug) l.iva_codigo = sug;
      pintarNueva();
    });
  });
  $("#nServicio").addEventListener("change", (e) => {
    const s = SERVICIOS.find((x) => x.id === Number(e.target.value)); e.target.value = "";
    if (!s) return;
    const precio = $("#nConIva").checked ? r2(s.precio * (1 + tarifaDe(s.iva_codigo) / 100)) : s.precio;
    const vacia = N.lineas.findIndex((l) => !l.detalle && !l.cabys && !l.precio);
    const l = { detalle: s.nombre, cabys: s.cabys, cantidad: 1, precio, iva_codigo: s.iva_codigo };
    if (vacia >= 0) N.lineas[vacia] = l; else N.lineas.push(l);
    pintarNueva();
  });
  $("#nLineaLibre").addEventListener("click", () => { N.lineas.push(lineaVacia()); pintarNueva(); });
  $("#nConIva").addEventListener("change", totales);
  fN.tipo.addEventListener("change", pintarNueva);
  fN.condicion.addEventListener("change", () => ($("#nDiasLbl").hidden = fN.condicion.value !== "credito"));
  $("#nLimpiar").addEventListener("click", () => { N = { cliente: null, lineas: [lineaVacia()], reemplaza: null }; fN.reset(); $("#nReemplaza").hidden = true; $("#nTitulo").textContent = "Nueva factura"; pintarNueva(); });

  // buscador de clientes
  const inpCli = $("#nCliente"), lista = $("#nCliLista");
  inpCli.addEventListener("input", () => {
    N.cliente = null;
    const q = inpCli.value.trim().toLowerCase();
    const r = !q ? CLIENTES.slice(0, 8) : CLIENTES.filter((c) => c.nombre.toLowerCase().includes(q) || String(c.identificacion || "").includes(q)).slice(0, 8);
    lista.innerHTML = r.map((c) => `<li data-cli="${c.id}"><b>${esc(c.nombre)}</b> <small>${esc(c.identificacion || "")}</small></li>`).join("") || `<li class="vacio">Ninguno. Use “+ Nuevo”.</li>`;
    lista.hidden = false;
  });
  inpCli.addEventListener("focus", () => inpCli.dispatchEvent(new Event("input")));
  inpCli.addEventListener("blur", () => setTimeout(() => (lista.hidden = true), 200));
  lista.addEventListener("mousedown", (e) => {
    const li = e.target.closest("[data-cli]"); if (!li) return;
    N.cliente = CLIENTES.find((c) => c.id === Number(li.dataset.cli)); pintarNueva();
  });
  $("#nCliNuevo").addEventListener("click", () => abrirCliente(null, (c) => { N.cliente = c; pintarNueva(); }));

  fN.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#nMsg"); msg.textContent = "";
    const tipo = fN.tipo.value;
    if (tipo === "01" && !N.cliente) return (msg.textContent = "Escoja el cliente (o haga un tiquete).");
    if (tipo === "01" && !N.cliente.identificacion) return (msg.textContent = "Ese cliente no tiene identificación: edítelo en Clientes.");
    const lineas = N.lineas.filter((l) => l.detalle || l.cabys || l.precio);
    if (!lineas.length) return (msg.textContent = "Agregue al menos un renglón.");
    for (const l of lineas) {
      if (!l.detalle.trim()) return (msg.textContent = "Cada renglón necesita descripción.");
      if (!/^\d{13}$/.test(String(l.cabys).trim())) return (msg.textContent = `“${l.detalle}”: el CABYS son 13 números (use la lupa).`);
      if (!(Number(l.cantidad) > 0) || !(Number(l.precio) > 0)) return (msg.textContent = `“${l.detalle}”: revise cantidad y precio.`);
    }
    const total = $("#nTotales .total b").textContent;
    const quien = N.cliente ? esc(N.cliente.nombre) : "cliente de contado";
    if (!(await preguntar(`¿Emitir ${tipo === "01" ? "la factura" : "el tiquete"}?`,
      `<p>${quien} · <b>${total}</b></p><p class="ayuda">Se firma con su llave y se envía a Hacienda${INI.ambiente !== "produccion" ? " (ambiente de PRUEBAS)" : ""}. Después ya no se puede cambiar: se corrige con nota de crédito.</p>`, "Emitir"))) return;
    const b = { tipo, cliente_id: N.cliente?.id || null, condicion: fN.condicion.value, dias: Number(fN.dias.value) || 30, medio: fN.medio.value,
      nota: fN.nota.value.trim() || null, reemplaza_id: N.reemplaza || null,
      lineas: lineas.map((l) => ({ ...l, con_iva: $("#nConIva").checked, servicio: true, cabys: String(l.cabys).trim(), detalle: l.detalle.trim() })) };
    try {
      const d = await ocupado("Firmando y enviando a Hacienda…", () => pedir("docs:emitir", b));
      $("#nLimpiar").click();
      ir("facturas");
      $("#fMes").value = String(d.fecha_emision).slice(0, 7);
      await cargarDocs();
      verDoc(d.id);
      const [et] = ESTADOS[d.estado] || [d.estado];
      toast(`${TIPOS[d.tipo]} ${Number(d.numero)}: ${et}`, ["rechazado", "error"].includes(d.estado));
    } catch (er) { msg.textContent = er.message; }
  });

  async function reemplazar(d) {
    await prepararNueva();
    const x = d.datos;
    N = { reemplaza: d.id, lineas: (x.detalleServicio || []).map((l) => ({ detalle: l.detalle, cabys: l.codigoCabys, cantidad: Number(l.cantidad),
      precio: r2(Number(l.precioUnitario)), iva_codigo: l.impuesto?.[0]?.codigoTarifaIVA || "08" })), cliente: CLIENTES.find((c) => c.id === d.cliente_id) || null };
    $("#nConIva").checked = false;
    fN.tipo.value = d.tipo; fN.nota.value = d.nota || "";
    $("#nTitulo").textContent = "Corregir y volver a emitir";
    $("#nReemplaza").hidden = false;
    $("#nReemplaza").innerHTML = `Reemplaza ${esc(TIPOS[d.tipo].toLowerCase())} ${Number(d.numero)}, que Hacienda rechazó. Corrija lo que haga falta; el comprobante nuevo la menciona (código 16).`;
    ir("nueva");
  }

  // ---------- CABYS ----------
  let alEscogerCabys = null;
  function buscarCabys(fn) { alEscogerCabys = fn; $("#cbLista").innerHTML = ""; $("#cbMsg").textContent = ""; $("#dCabys").showModal(); $("#formCabys").q.focus(); }
  const ivaDeCabys = (imp) => ({ 13: "08", 4: "04", 2: "03", 1: "02", 0.5: "09" })[Number(imp)] || null;
  $("#formCabys").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#cbMsg").textContent = "Buscando…";
    try {
      const r = await pedir("hacienda:cabys", { q: e.target.q.value });
      $("#cbMsg").textContent = r.length ? "" : "No se encontró nada. Pruebe con otras palabras.";
      $("#cbLista").innerHTML = r.map((x, i) => `<li data-i="${i}"><span class="mono">${x.codigo}</span> ${esc(x.descripcion)} ${x.impuesto != null ? `<small>IVA ${x.impuesto} %</small>` : ""}</li>`).join("");
      $("#cbLista").onclick = (ev) => { const li = ev.target.closest("[data-i]"); if (!li) return; $("#dCabys").close(); alEscogerCabys?.(r[Number(li.dataset.i)]); };
    } catch (er) { $("#cbMsg").textContent = er.message; }
  });

  // =========================================================
  //  CLIENTES
  // =========================================================
  async function cargarClientes() {
    try { CLIENTES = await pedir("clientes:listar", { q: $("#cBuscar").value }); } catch (e) { return toast(e.message, true); }
    $("#tablaCli tbody").innerHTML = CLIENTES.map((c) => `<tr data-id="${c.id}"><td><b>${esc(c.nombre)}</b></td><td>${esc(c.identificacion || "")}</td><td>${esc(c.correo || "")}</td><td>${esc(c.telefono || "")}</td></tr>`).join("");
    $("#cVacio").hidden = CLIENTES.length > 0;
  }
  $("#cBuscar").addEventListener("input", () => { clearTimeout(cargarClientes.t); cargarClientes.t = setTimeout(cargarClientes, 250); });
  $("#cNuevo").addEventListener("click", () => abrirCliente(null, cargarClientes));
  $("#tablaCli").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-id]"); if (tr) abrirCliente(CLIENTES.find((c) => c.id === Number(tr.dataset.id)), cargarClientes); });
  const fC = $("#formCliente");
  let despuesCliente = null;
  function abrirCliente(c, despues) {
    despuesCliente = despues; fC.reset(); $("#clMsg").textContent = "";
    fC.id.value = c?.id || ""; fC.tipo_id.value = c?.tipo_id || "01"; fC.identificacion.value = c?.identificacion || "";
    fC.nombre.value = c?.nombre || ""; fC.correo.value = c?.correo || ""; fC.telefono.value = c?.telefono || ""; fC.notas.value = c?.notas || "";
    fC.actividad.innerHTML = `<option value="">—</option>` + (c?.actividad ? `<option selected>${esc(c.actividad)}</option>` : "");
    $("#clTitulo").textContent = c ? "Editar cliente" : "Nuevo cliente";
    $("#clBorrar").hidden = !c;
    $("#dCliente").showModal();
  }
  $("#clBuscar").addEventListener("click", async () => {
    try {
      const r = await pedir("hacienda:contribuyente", { cedula: fC.identificacion.value });
      if (!r.encontrado) return ($("#clMsg").textContent = "Hacienda no tiene esa cédula inscrita. Puede escribir el nombre a mano.");
      fC.nombre.value = r.nombre; if (r.tipo_id) fC.tipo_id.value = r.tipo_id;
      fC.actividad.innerHTML = `<option value="">—</option>` + r.actividades.map((a, i) => `<option value="${esc(a.codigo)}"${i === 0 ? " selected" : ""}>${esc(a.codigo)} · ${esc(a.descripcion)}</option>`).join("");
      $("#clMsg").textContent = r.moroso || r.omiso ? "Ojo: Hacienda lo reporta como moroso u omiso." : "";
    } catch (e) { $("#clMsg").textContent = e.message; }
  });
  fC.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(fC));
    try {
      const r = await pedir("clientes:guardar", { ...d, id: d.id ? Number(d.id) : null });
      $("#dCliente").close();
      CLIENTES = await pedir("clientes:listar", {});
      despuesCliente?.(CLIENTES.find((c) => c.id === Number(r.id)));
      toast("Cliente guardado");
    } catch (er) { $("#clMsg").textContent = er.message; }
  });
  $("#clBorrar").addEventListener("click", async () => {
    if (!(await preguntar("¿Borrar el cliente?", `<p>${esc(fC.nombre.value)}</p>`, "Borrar"))) return;
    try { await pedir("clientes:borrar", { id: Number(fC.id.value) }); $("#dCliente").close(); cargarClientes(); } catch (e) { $("#clMsg").textContent = e.message; }
  });

  // =========================================================
  //  SERVICIOS
  // =========================================================
  async function cargarServicios() {
    try { SERVICIOS = await pedir("servicios:listar"); } catch (e) { return toast(e.message, true); }
    $("#tablaSer tbody").innerHTML = SERVICIOS.map((s) => `<tr data-id="${s.id}"><td><b>${esc(s.nombre)}</b></td><td class="mono">${esc(s.cabys)}</td><td>${tarifaDe(s.iva_codigo)} %</td><td class="num">${fmt(s.precio)}</td></tr>`).join("");
    $("#sVacio").hidden = SERVICIOS.length > 0;
  }
  const fS = $("#formServicio");
  function abrirServicio(s) {
    fS.reset(); $("#seMsg").textContent = "";
    fS.iva_codigo.innerHTML = opcionesIva(s?.iva_codigo || "08");
    fS.id.value = s?.id || ""; fS.nombre.value = s?.nombre || ""; fS.cabys.value = s?.cabys || ""; fS.precio.value = s?.precio ?? "";
    $("#seBorrar").hidden = !s;
    $("#dServicio").showModal();
  }
  $("#sNuevo").addEventListener("click", () => abrirServicio(null));
  $("#tablaSer").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-id]"); if (tr) abrirServicio(SERVICIOS.find((s) => s.id === Number(tr.dataset.id))); });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-cabys=formServicio]");
    if (b) buscarCabys((r) => { fS.cabys.value = r.codigo; if (!fS.nombre.value) fS.nombre.value = r.descripcion.slice(0, 200); const s = ivaDeCabys(r.impuesto); if (s) fS.iva_codigo.value = s; });
  });
  fS.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(fS));
    try { await pedir("servicios:guardar", { ...d, id: d.id ? Number(d.id) : null, precio: Number(d.precio) }); $("#dServicio").close(); cargarServicios(); toast("Servicio guardado"); }
    catch (er) { $("#seMsg").textContent = er.message; }
  });
  $("#seBorrar").addEventListener("click", async () => { try { await pedir("servicios:borrar", { id: Number(fS.id.value) }); $("#dServicio").close(); cargarServicios(); } catch (e) { $("#seMsg").textContent = e.message; } });

  // =========================================================
  //  REPORTES
  // =========================================================
  async function cargarReporte() {
    let r;
    try { r = await pedir("reportes:mes", { mes: $("#rMes").value }); } catch (e) { return toast(e.message, true); }
    $("#rCifras").innerHTML = `<div><small>Ventas (${r.comprobantes})</small><b>${fmt(r.total_ventas)}</b></div>
      <div><small>Notas de crédito (${r.notas})</small><b>−${fmt(r.total_notas)}</b></div>
      <div><small>Neto</small><b>${fmt(r.neto)}</b></div><div><small>IVA neto</small><b>${fmt(r.iva_neto)}</b></div>`;
    $("#tablaTar tbody").innerHTML = r.por_tarifa.map((t) => `<tr><td>${t.tarifa != null ? t.tarifa + " %" : esc(t.codigo)}</td><td class="num">${fmt(t.base)}</td><td class="num">${fmt(t.iva)}</td></tr>`).join("")
      || `<tr><td colspan="3" class="vacio">Sin comprobantes aceptados en este mes.</td></tr>`;
    const g = r.gastos || {};
    $("#rGastos").innerHTML = `<div><small>Gastos (${g.cantidad || 0})</small><b>${fmt(g.total)}</b></div>
      <div><small>IVA pagado</small><b>${fmt(g.iva)}</b></div><div><small>IVA acreditable</small><b>${fmt(g.iva_acreditable)}</b></div>
      <div><small>IVA a pagar (aprox.)</small><b>${fmt(Math.max(0, r2((r.iva_neto || 0) - (g.iva_acreditable || 0))))}</b></div>
      ${g.sin_contestar ? `<div><small>Sin contestar</small><b class="rojo">${g.sin_contestar}</b></div>` : ""}`;
  }
  $("#rMes").addEventListener("change", cargarReporte);
  $("#rExportar").addEventListener("click", async () => {
    try { const r = await pedir("reportes:exportar", { mes: $("#rMes").value }); if (r.carpeta) toast(`${r.cantidad} comprobantes${r.gastos ? ` y ${r.gastos} gastos` : ""} guardados en ${r.carpeta}`); } catch (e) { toast(e.message, true); }
  });

  // =========================================================
  //  CONFIGURACIÓN
  // =========================================================
  const fE = $("#formEmisor"), fH = $("#formHacienda"), fM = $("#formCorreo"), fP = $("#formPdf");
  let LOGO;
  async function cargarConfig() {
    let c;
    try { c = await pedir("config:leer"); } catch (e) { return toast(e.message, true); }
    const e = c.emisor || {};
    for (const k of ["tipo_id", "identificacion", "nombre", "nombre_comercial", "provincia", "canton", "distrito", "telefono", "otras_senas", "correo"]) if (fE[k]) fE[k].value = e[k] ?? (k === "tipo_id" ? "01" : "");
    $("#eActividad").innerHTML = `<option value="">—</option>` + (e.actividad ? `<option value="${esc(e.actividad)}" selected>${esc(e.actividad)}</option>` : "");
    $("#eActOtro").value = "";
    $$("input[name=ambiente]", fH).forEach((r) => (r.checked = r.value === c.hacienda.ambiente));
    fH.usuario_pruebas.value = c.hacienda.usuario_pruebas; fH.usuario_produccion.value = c.hacienda.usuario_produccion;
    for (const a of ["pruebas", "produccion"]) {
      fH["clave_" + a].value = ""; fH["pin_" + a].value = "";
      fH["clave_" + a].placeholder = c.secretos["clave_" + a] ? "•••••• (guardada; escriba para cambiarla)" : "";
      fH["pin_" + a].placeholder = c.secretos["pin_" + a] ? "•••• (guardado)" : "";
      $(`[data-tiene=p12_${a}]`).innerHTML = c.secretos["p12_" + a] ? '<span class="verde">✓ llave guardada</span>' : '<span class="rojo">sin llave</span>';
    }
    const cons = ["pruebas", "produccion"].flatMap((a) => ["01", "03", "04"].map((t) => ({ a, t, n: (c.consecutivos.find((x) => x.ambiente === a && x.tipo === t) || {}).siguiente || 1 })));
    $("#tablaCons tbody").innerHTML = cons.map((x) => `<tr><td>${x.a === "produccion" ? "Producción" : "Pruebas"}</td><td>${TIPOS[x.t]}</td>
      <td><input type="number" min="1" value="${x.n}" data-cons="${x.a}|${x.t}" class="num corto" /></td><td><button class="btn btn--linea btn--sm" data-cons-guardar="${x.a}|${x.t}">Cambiar</button></td></tr>`).join("");
    const m = c.correo || {};
    fM.servidor.value = m.servidor || "smtp.gmail.com"; fM.puerto.value = m.puerto || 465; fM.usuario.value = m.usuario || ""; fM.nombre.value = m.nombre || "";
    fM.clave.value = ""; fM.clave.placeholder = c.correo_clave ? "•••• (guardada)" : "";
    fM.automatico.checked = m.automatico !== false; fM.copia.checked = !!m.copia;
    LOGO = c.pdf.logo || null; fP.nota.value = c.pdf.nota || ""; pintarLogo();
    const rr = c.respaldo || {};
    $("#rInfo").innerHTML = rr.carpeta ? `Carpeta: <b>${esc(rr.carpeta)}</b>${rr.ultimo ? ` · último respaldo: ${esc(new Date(rr.ultimo).toLocaleString("es-CR"))}` : ""}` : '<span class="rojo">Todavía no hay carpeta de respaldo.</span>';
    $("#rArchivo").textContent = "La base de datos está en: " + INI.archivo;
  }
  $("#eBuscar").addEventListener("click", async () => {
    try {
      const r = await pedir("hacienda:contribuyente", { cedula: fE.identificacion.value });
      if (!r.encontrado) return ($("#eMsg").textContent = "Hacienda no tiene esa cédula.");
      fE.nombre.value = r.nombre; if (r.tipo_id) fE.tipo_id.value = r.tipo_id;
      const actual = $("#eActividad").value;
      $("#eActividad").innerHTML = `<option value="">—</option>` + r.actividades.map((a) => `<option value="${esc(a.codigo)}"${a.codigo === actual ? " selected" : ""}>${esc(a.codigo)} · ${esc(a.descripcion)}</option>`).join("");
      if (!actual && r.actividades[0]) $("#eActividad").value = r.actividades[0].codigo;
      $("#eMsg").textContent = "Datos traídos de Hacienda. Revise y guarde.";
    } catch (e) { $("#eMsg").textContent = e.message; }
  });
  fE.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(fE));
    d.actividad = (d.actividad_otro || "").trim() || d.actividad;
    try { const r = await pedir("config:emisor", d); $("#eMsg").textContent = r.falta.length ? "Guardado. Falta: " + r.falta.join(" · ") : "Guardado ✓"; refrescarInicio(); }
    catch (er) { $("#eMsg").textContent = er.message; }
  });
  fH.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(fH));
    if (d.ambiente === "produccion" && INI.ambiente !== "produccion" && !(await preguntar("¿Pasar a producción?", "<p>Desde ahora lo que emita va a Hacienda de verdad y tiene validez fiscal.</p>", "Pasar a producción"))) return;
    try { await pedir("config:hacienda", d); $("#hMsg").textContent = "Guardado ✓"; await refrescarInicio(); cargarConfig(); } catch (er) { $("#hMsg").textContent = er.message; }
  });
  fH.addEventListener("click", async (e) => {
    const ll = e.target.closest("[data-llave]");
    if (ll) { try { const r = await pedir("config:llave", { ambiente: ll.dataset.llave }); if (r.ok) { toast("Llave guardada"); cargarConfig(); refrescarInicio(); } } catch (er) { toast(er.message, true); } }
    const pr = e.target.closest("[data-probar]");
    if (pr) {
      try { await ocupado("Probando con Hacienda…", () => pedir("config:probar", { ambiente: pr.dataset.probar })); toast("Conexión y llave correctas ✓"); }
      catch (er) { toast(er.message, true); }
    }
  });
  $("#tablaCons").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-cons-guardar]"); if (!b) return;
    const [ambiente, tipo] = b.dataset.consGuardar.split("|");
    try { await pedir("config:consecutivo", { ambiente, tipo, siguiente: $(`[data-cons="${b.dataset.consGuardar}"]`).value }); toast("Consecutivo cambiado"); }
    catch (er) { toast(er.message, true); cargarConfig(); }
  });
  fM.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(fM));
    try { await pedir("config:correo", { ...d, automatico: fM.automatico.checked, copia: fM.copia.checked }); $("#mMsg").textContent = "Guardado ✓"; fM.clave.value = ""; refrescarInicio(); cargarConfig(); }
    catch (er) { $("#mMsg").textContent = er.message; }
  });
  $("#mProbar").addEventListener("click", async () => {
    try { await ocupado("Mandando el correo de prueba…", () => pedir("config:correo-probar", {})); $("#mMsg").textContent = "Correo de prueba enviado ✓ (revise su bandeja)"; }
    catch (er) { $("#mMsg").textContent = er.message; }
  });
  // el logo se pasa a JPEG con fondo blanco (así va dentro del PDF)
  $("#pLogo").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const img = new Image();
    img.onload = () => {
      const max = 300, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      LOGO = { jpgBase64: c.toDataURL("image/jpeg", 0.9).split(",")[1], ancho: c.width, alto: c.height };
      URL.revokeObjectURL(img.src); pintarLogo();
    };
    img.src = URL.createObjectURL(f);
  });
  function pintarLogo() {
    $("#pLogoVista").hidden = !LOGO; $("#pQuitar").hidden = !LOGO;
    if (LOGO) $("#pLogoVista").src = "data:image/jpeg;base64," + LOGO.jpgBase64;
  }
  $("#pQuitar").addEventListener("click", () => { LOGO = null; $("#pLogo").value = ""; pintarLogo(); });
  fP.addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await pedir("config:pdf", { nota: fP.nota.value, logo: LOGO }); $("#pMsg").textContent = "Guardado ✓"; } catch (er) { $("#pMsg").textContent = er.message; }
  });
  $("#rCarpeta").addEventListener("click", async () => { try { const r = await pedir("config:respaldo-carpeta"); if (r.carpeta) { toast("Respaldo hecho en " + r.carpeta); cargarConfig(); } } catch (e) { toast(e.message, true); } });
  $("#rAhora").addEventListener("click", async () => { try { const r = await pedir("respaldo:ahora"); toast("Respaldo hecho: " + r.archivo); cargarConfig(); } catch (e) { toast(e.message, true); } });
  $("#rRestaurar").addEventListener("click", async () => {
    if (!(await preguntar("¿Restaurar un respaldo?", "<p>Lo que tiene ahora se cambia por el respaldo que escoja (se guarda una copia de lo actual). El programa se vuelve a abrir.</p>", "Escoger respaldo…"))) return;
    try { await pedir("respaldo:restaurar"); } catch (e) { toast(e.message, true); }
  });

  // ---------- arranque ----------
  window.mf.alCambiar(() => { if (!$("#v-facturas").hidden) cargarDocs(); if (!$("#v-gastos").hidden) cargarGastos(); else contarGastos(); });
  refrescarInicio().then(() => { ir(INI.falta.length ? "config" : "facturas"); contarGastos(); }).catch((e) => toast(e.message, true));
})();
