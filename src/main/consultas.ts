// Consultas públicas de Hacienda (no necesitan usuario): catálogo CABYS y contribuyentes por cédula.
const corto = (e: unknown) => String((e as Error)?.message || e).replace(/\s+/g, " ").slice(0, 200);

export async function buscarCabys(q: string) {
  const texto = String(q || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const codigo = /^\d{13}$/.test(texto) ? texto : "";
  if (!codigo && texto.length < 3) throw new Error("Escriba al menos 3 letras.");
  const url = codigo ? `https://api.hacienda.go.cr/fe/cabys?codigo=${codigo}` : `https://api.hacienda.go.cr/fe/cabys?q=${encodeURIComponent(texto)}&top=30`;
  let r: Response;
  try { r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) }); }
  catch (e) { throw new Error("No se pudo consultar el catálogo de Hacienda: " + corto(e)); }
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`El catálogo de Hacienda respondió ${r.status}. Intente de nuevo en un rato.`);
  const j = await r.json().catch(() => null) as unknown;
  const lista = (Array.isArray(j) ? j : (j as { cabys?: unknown[] } | null)?.cabys || []) as Record<string, unknown>[];
  return lista.slice(0, 30).map((x) => ({
    codigo: String(x.codigo || ""), descripcion: String(x.descripcion || ""),
    impuesto: x.impuesto == null ? null : Number(x.impuesto),
  })).filter((x) => /^[0-9]{13}$/.test(x.codigo));
}

const TIPO: Record<string, string> = { "01": "01", "02": "02", "03": "03", "04": "04" };
export async function buscarContribuyente(cedula: string) {
  const id = String(cedula || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (!/^[0-9A-Z]{9,12}$/.test(id)) throw new Error("Revise la cédula (9 a 12 caracteres).");
  let r: Response;
  try { r = await fetch(`https://api.hacienda.go.cr/fe/ae?identificacion=${id}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) }); }
  catch (e) { throw new Error("No se pudo consultar a Hacienda: " + corto(e)); }
  if (r.status === 404) return { encontrado: false as const };
  if (!r.ok) throw new Error(`Hacienda respondió ${r.status}.`);
  const j = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (!j || !j.nombre) return { encontrado: false as const };
  const acts = (Array.isArray(j.actividades) ? j.actividades as Record<string, unknown>[] : [])
    .filter((a) => String(a.estado || "A").toUpperCase() === "A" && /^([0-9]{4}\.[0-9]|[0-9]{6})$/.test(String(a.codigo || "").trim()))
    .sort((a, b) => (String(a.tipo) === "P" ? 0 : 1) - (String(b.tipo) === "P" ? 0 : 1))
    .map((a) => ({ codigo: String(a.codigo).trim(), descripcion: String(a.descripcion || "").replace(/\s+/g, " ").trim().slice(0, 160) }));
  const sit = (j.situacion || {}) as Record<string, unknown>;
  return {
    encontrado: true as const, identificacion: id, nombre: String(j.nombre).trim().slice(0, 100),
    tipo_id: TIPO[String(j.tipoIdentificacion || "")] || null, actividades: acts,
    moroso: String(sit.moroso || "").toUpperCase() === "SI", omiso: String(sit.omiso || "").toUpperCase() === "SI",
  };
}
