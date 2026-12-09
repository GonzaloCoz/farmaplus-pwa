import { supabase } from "@/integrations/supabase/client";
import { isTauriEnvironment } from "@/services/mysqlTauriBridge";
import { getSessionToken } from "@/services/vault";

export type EstadoInterfarmacia = "Abierto" | "En tránsito" | "Recibido" | "Con diferencia" | "Auditado" | "Anulado";

export type OrigenFiscalInterfarmacia = {
  nombre?: string;
  razon_social?: string;
  domicilio?: string;
  ciudad?: string;
  provincia?: string;
  cod_postal?: string;
  telefono?: string;
  cuit?: string;
  iibb?: string;
  condicion_iva?: string;
};

export type SucursalFiscalDbRow = OrigenFiscalInterfarmacia & {
  branch_id: number;
  branch_name: string;
  nombre: string;
};

function normalizeSucursalFiscalKey(raw: string): string {
  return (raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/^(?:NVA\s+BS\s+AS|BS\s+AS|GBA|INT|CBA|NVA|Z\s+BS\s+AS)\s*-\s*/i, "")
    .replace(/^(?:FARMAPLUS|FARMACIA|SUCURSAL|SUC\.?)\s+/i, "")
    .replace(/\s*-\s*DANESA\b/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

let cachedSucursalesFiscales: Map<string, SucursalFiscalDbRow> | null = null;

export async function fetchSucursalFiscal(
  branchName?: string | null
): Promise<SucursalFiscalDbRow | null> {
  if (!branchName) return null;
  if (!cachedSucursalesFiscales) {
    try {
      const { data, error } = await (supabase as any)
        .from("sucursales_fiscales")
        .select(
          "branch_id,branch_name,nombre,razon_social,domicilio,ciudad,provincia,cod_postal,telefono,cuit,iibb,condicion_iva"
        );
      if (!error && Array.isArray(data)) {
        const map = new Map<string, SucursalFiscalDbRow>();
        for (const row of data as SucursalFiscalDbRow[]) {
          map.set(normalizeSucursalFiscalKey(row.branch_name), row);
        }
        cachedSucursalesFiscales = map;
      }
    } catch {
      return null;
    }
  }
  return cachedSucursalesFiscales?.get(normalizeSucursalFiscalKey(branchName)) ?? null;
}

export type InterfarmaciaRow = {
  id: string;
  nroEnvio: string;
  fechaRecepcion: string;
  sucursalOrigen: string;
  sucursalDestino: string;
  sucursalOrigenRaw?: string;
  sucursalDestinoRaw?: string;
  estado: EstadoInterfarmacia;
  totalSkus: number;
  unidadesEnviadas: number;
  unidadesRecibidas: number | null;
  unidadesSueltasEnviadas?: number;
  unidadesSueltasRecibidas?: number;
  fechaEnvio: string;
  usuarioEnvio: string;
  usuarioRecepcion: string | null;
  tags: string[];
  observacion: string;
  idProducto?: string;
  troquel?: string;
  precioPvp?: number;
  costoPPP?: number;
  origenFiscal?: OrigenFiscalInterfarmacia | null;
  isSubRow?: boolean;
  subRows?: InterfarmaciaRow[];
};

type EnvioDbRow = {
  id_envio_global: number;
  suc_origen_nombre: string;
  suc_destino_nombre: string;
  fecha_envio: string;
  fecha_recepcion: string | null;
  id_estado_plex: number;
  estado: EstadoInterfarmacia;
  total_skus: number;
  unidades_enviadas: number;
  unidades_recibidas: number | null;
  operador_envio: string | null;
  operador_recepcion: string | null;
  descripcion: string | null;
  auditado: boolean;
  observacion_auditoria: string | null;
  origen_fiscal?: OrigenFiscalInterfarmacia | null;
  sincronizado_en: string;
};

type LineaDbRow = {
  id_envio_global: number;
  orden: number;
  id_producto: number;
  ean: string;
  troquel?: string | null;
  producto: string;
  laboratorio: string;
  rubro: string;
  cantidad_enviada: number;
  cantidad_recibida: number | null;
  unidades_sueltas_enviadas?: number | null;
  unidades_sueltas_recibidas?: number | null;
  precio_pvp?: number | null;
  costo_ppp: number;
  lote_vto: string | null;
  lote_fecha_vto: string | null;
};

function toLocalDateTimeString(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function buildTags(e: EnvioDbRow): string[] {
  if (e.estado === "Abierto") return ["F10 sin F12", "Sin egreso de stock"];
  if (e.estado === "Anulado") return ["Anulado"];
  if (e.estado === "Auditado" || e.auditado) return ["Auditado"];
  if (e.estado === "Con diferencia") {
    const diff = (e.unidades_recibidas ?? 0) - e.unidades_enviadas;
    const sign = diff > 0 ? `+${diff}` : `${diff}`;
    return [`Diferencia (${sign} u.)`, "Revisar"];
  }
  if (e.estado === "En tránsito") {
    const hours = (Date.now() - new Date(e.fecha_envio).getTime()) / 3_600_000;
    if (hours >= 72) return ["Sin recepción", "+72 hs"];
    if (hours >= 48) return ["Sin recepción", "+48 hs"];
    return ["Sin recepción"];
  }
  return ["Completo"];
}

type PlexEnvioRaw = {
  id_envio: number;
  id_envio_global: number;
  fecha_envio: string;
  fecha_recepcion: string | null;
  descripcion: string;
  suc_origen: number;
  origen_nombre: string;
  suc_destino: number;
  destino_nombre: string;
  id_estado: number;
  operador_envio: string;
  operador_recepcion: string | null;
  origen_fiscal?: OrigenFiscalInterfarmacia | null;
};

type PlexLineaRaw = {
  id_envio_global: number;
  orden: number;
  id_producto: number;
  ean: string;
  troquel?: string;
  producto: string;
  laboratorio: string;
  rubro: string;
  cantidad_enviada: number;
  cantidad_recibida: number | null;
  unidades_sueltas_enviadas?: number;
  unidades_sueltas_recibidas?: number;
  precio_pvp?: number;
  costo_ppp: number;
  lote_vto: string | null;
  lote_fecha_vto: string | null;
};

type PlexInterfarmaciasResult = {
  envios: PlexEnvioRaw[];
  lineas: PlexLineaRaw[];
};

const ROMANS = new Set(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "CBA", "NVA"]);
const SMALL_WORDS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y"]);

function cleanBranchName(raw: string | null | undefined, sucId: number): string {
  if (!raw || !raw.trim()) return `Sucursal #${sucId}`;
  const stripped = raw
    .trim()
    .replace(/^NVA\s+BS\s+AS\s*-\s*/i, "NVA - ")
    .replace(/^(?:Z\s+)?(?:BS\s+AS|GBA|INT)\s*-\s*/i, "")
    .replace(/^CBA\s*-\s*/i, "CBA - ")
    .replace(/\s*-\s*DANESA\b/i, "");
  return stripped
    .split(/\s+/)
    .map((w, idx) => {
      const up = w.toUpperCase();
      if (ROMANS.has(up)) return up;
      if (idx > 0 && SMALL_WORDS.has(up)) return up.toLowerCase();
      return up.charAt(0) + up.slice(1).toLowerCase();
    })
    .join(" ");
}

function toTimestamptzAr(dtStr: string | null | undefined): string | null {
  if (!dtStr || !dtStr.trim()) return null;
  const clean = dtStr.trim().replace(" ", "T");
  if (/[+-]\d{2}:\d{2}$|Z$/i.test(clean)) return clean;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clean)) return `${clean}:00-03:00`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return `${clean}T00:00:00-03:00`;
  return `${clean}-03:00`;
}

async function fetchAuditedIdsFromSupabase(sinceIso: string): Promise<Set<number>> {
  try {
    const { data, error } = await (supabase as any)
      .from("interfarmacias_envios")
      .select("id_envio_global")
      .eq("auditado", true)
      .gte("fecha_envio", sinceIso);
    if (error || !Array.isArray(data)) return new Set();
    return new Set(data.map((r: any) => Number(r.id_envio_global)).filter(Number.isFinite));
  } catch {
    return new Set();
  }
}

async function syncPlexRowsToSupabase(
  enviosPayload: Array<Record<string, unknown>>,
  lineasPayload: Array<Record<string, unknown>>,
  abiertosActivos: number[]
): Promise<{ synced: boolean; error?: string }> {
  try {
    const ENVIO_CHUNK = 250;
    const LINEA_CHUNK = 250;

    if (enviosPayload.length === 0) {
      const { error } = await (supabase as any).rpc("sincronizar_interfarmacias_lote", {
        p_envios: [],
        p_lineas: [],
        p_abiertos_activos: abiertosActivos,
      });
      if (error) return { synced: false, error: error.message };
      return { synced: true };
    }

    for (let i = 0; i < enviosPayload.length; i += ENVIO_CHUNK) {
      const slice = enviosPayload.slice(i, i + ENVIO_CHUNK);
      const isLastEnvioBatch = i + ENVIO_CHUNK >= enviosPayload.length && lineasPayload.length === 0;
      const { error } = await (supabase as any).rpc("sincronizar_interfarmacias_lote", {
        p_envios: slice,
        p_lineas: [],
        p_abiertos_activos: isLastEnvioBatch ? abiertosActivos : null,
      });
      if (error) return { synced: false, error: error.message };
    }

    for (let i = 0; i < lineasPayload.length; i += LINEA_CHUNK) {
      const slice = lineasPayload.slice(i, i + LINEA_CHUNK);
      const isLast = i + LINEA_CHUNK >= lineasPayload.length;
      const { error } = await (supabase as any).rpc("sincronizar_interfarmacias_lote", {
        p_envios: [],
        p_lineas: slice,
        p_abiertos_activos: isLast ? abiertosActivos : null,
      });
      if (error) return { synced: false, error: error.message };
    }

    return { synced: true };
  } catch (err: any) {
    return { synced: false, error: err?.message || String(err) };
  }
}

function getEffectiveSyncStartDate(): {
  prevMonthFirstDayStr: string;
  prevMonthIso: string;
  firstDayStr: string;
  firstOfMonthIso: string;
} {
  const now = new Date();
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthFirstDayStr = `${prevMonthStart.getFullYear()}-${String(prevMonthStart.getMonth() + 1).padStart(2, "0")}-01`;
  const prevMonthIso = `${prevMonthFirstDayStr}T00:00:00-03:00`;

  const firstDayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const firstOfMonthIso = `${firstDayStr}T00:00:00-03:00`;

  return { prevMonthFirstDayStr, prevMonthIso, firstDayStr, firstOfMonthIso };
}

async function fetchFromPlexTauri(desdeStr: string): Promise<{
  rows: InterfarmaciaRow[];
  lastSyncedAt: string | null;
  source?: "plex";
  syncedToSupabase?: boolean;
  syncError?: string;
  error?: string;
} | null> {
  if (!isTauriEnvironment()) return null;
  try {
    const password = await getSessionToken();
    const { invoke } = await import("@tauri-apps/api/core");
    const [res, auditedIds] = await Promise.all([
      invoke<PlexInterfarmaciasResult>("cargar_interfarmacias_plex", {
        host: "172.30.40.62",
        port: 3306,
        user: "root",
        password,
        database: "onze_center",
        desde: desdeStr,
      }),
      fetchAuditedIdsFromSupabase(`${desdeStr}T00:00:00-03:00`),
    ]);

    const lineasByEnvio = new Map<number, PlexLineaRaw[]>();
    for (const ln of res.lineas) {
      const list = lineasByEnvio.get(ln.id_envio_global) ?? [];
      list.push(ln);
      lineasByEnvio.set(ln.id_envio_global, list);
    }

    const nowIso = new Date().toISOString();
    const enviosSyncPayload: Array<Record<string, unknown>> = [];
    const lineasSyncPayload: Array<Record<string, unknown>> = [];
    const abiertosActivos: number[] = [];

    const rows: InterfarmaciaRow[] = res.envios.map((e) => {
      const nro = String(e.id_envio_global);
      const lines = lineasByEnvio.get(e.id_envio_global) ?? [];
      const unidadesEnviadas = lines.reduce((acc, l) => acc + Number(l.cantidad_enviada || 0), 0);
      const isReceived = e.id_estado === 10;
      const unidadesRecibidas = isReceived
        ? lines.reduce((acc, l) => acc + Number(l.cantidad_recibida ?? 0), 0)
        : null;

      let estado: EstadoInterfarmacia = "En tránsito";
      if (e.id_estado === 1) {
        estado = "Abierto";
        abiertosActivos.push(e.id_envio_global);
      } else if (auditedIds.has(e.id_envio_global)) {
        estado = "Auditado";
      } else if (e.id_estado === 11) {
        estado = "Anulado";
      } else if (e.id_estado === 10) {
        const hasDiff =
          lines.some(
            (l) => l.cantidad_recibida !== null && Number(l.cantidad_recibida) !== Number(l.cantidad_enviada)
          ) || (unidadesRecibidas !== null && unidadesRecibidas !== unidadesEnviadas);
        estado = hasDiff ? "Con diferencia" : "Recibido";
      }

      const origenNombre = cleanBranchName(e.origen_nombre, e.suc_origen);
      const destinoNombre = cleanBranchName(e.destino_nombre, e.suc_destino);
      const fechaEnvioTz = toTimestamptzAr(e.fecha_envio) || nowIso;
      const fechaRecepTz = toTimestamptzAr(e.fecha_recepcion);

      enviosSyncPayload.push({
        id_envio_global: e.id_envio_global,
        id_envio: e.id_envio,
        suc_origen_id: e.suc_origen,
        suc_origen_nombre: origenNombre,
        suc_destino_id: e.suc_destino,
        suc_destino_nombre: destinoNombre,
        fecha_envio: fechaEnvioTz,
        fecha_recepcion: fechaRecepTz,
        id_estado_plex: e.id_estado,
        estado,
        total_skus: lines.length,
        unidades_enviadas: Number(unidadesEnviadas.toFixed(2)),
        unidades_recibidas: unidadesRecibidas !== null ? Number(unidadesRecibidas.toFixed(2)) : null,
        operador_envio: e.operador_envio?.trim() || null,
        operador_recepcion: e.operador_recepcion?.trim() || null,
        descripcion: e.descripcion?.trim() || null,
        origen_fiscal: e.origen_fiscal ?? null,
        sincronizado_en: nowIso,
      });

      for (const ln of lines) {
        lineasSyncPayload.push({
          id_envio_global: e.id_envio_global,
          orden: ln.orden,
          id_producto: ln.id_producto,
          ean: (ln.ean || "").trim(),
          troquel: (ln.troquel || "").trim(),
          producto: (ln.producto || `SKU ${ln.id_producto}`).trim(),
          laboratorio: (ln.laboratorio || "").trim(),
          rubro: (ln.rubro || "").trim(),
          cantidad_enviada: Number(Number(ln.cantidad_enviada || 0).toFixed(2)),
          cantidad_recibida:
            isReceived && ln.cantidad_recibida !== null && ln.cantidad_recibida !== undefined
              ? Number(Number(ln.cantidad_recibida).toFixed(2))
              : null,
          unidades_sueltas_enviadas: Number(ln.unidades_sueltas_enviadas ?? 0),
          unidades_sueltas_recibidas: isReceived ? Number(ln.unidades_sueltas_recibidas ?? 0) : 0,
          precio_pvp: Number(Number(ln.precio_pvp ?? 0).toFixed(2)),
          costo_ppp: Number(Number(ln.costo_ppp ?? 0).toFixed(2)),
          lote_vto: ln.lote_vto?.trim() || null,
          lote_fecha_vto: ln.lote_fecha_vto?.trim() || null,
        });
      }

      const subRows: InterfarmaciaRow[] = lines.map((ln) => {
        const recQty =
          isReceived && ln.cantidad_recibida !== null && ln.cantidad_recibida !== undefined
            ? Number(ln.cantidad_recibida)
            : null;
        const itemDiff = recQty !== null ? recQty - Number(ln.cantidad_enviada) : 0;
        const itemEstado: EstadoInterfarmacia =
          estado === "Abierto"
            ? "Abierto"
            : estado === "Anulado"
              ? "Anulado"
              : estado === "En tránsito"
                ? "En tránsito"
                : estado === "Auditado"
                  ? "Auditado"
                  : itemDiff !== 0
                    ? "Con diferencia"
                    : "Recibido";
        const obsParts: string[] = [];
        if (estado === "Abierto") {
          obsParts.push("F10 sin F12 (sin egreso de stock)");
        }
        if (isReceived && itemDiff !== 0) {
          obsParts.push(`Diferencia ${itemDiff > 0 ? `+${itemDiff}` : itemDiff} u. en envío ${nro}`);
        }
        if (ln.lote_vto) obsParts.push(`Lote ${ln.lote_vto}`);
        if (ln.lote_fecha_vto) obsParts.push(`Vto ${ln.lote_fecha_vto}`);

        return {
          id: `${nro}::${ln.id_producto}-${ln.orden}`,
          nroEnvio: ln.ean || String(ln.id_producto),
          idProducto: String(ln.id_producto),
          troquel: (ln.troquel || "").trim(),
          precioPvp: Number(ln.precio_pvp ?? 0),
          costoPPP: Number(ln.costo_ppp ?? 0),
          fechaRecepcion: ln.rubro || "—",
          sucursalOrigen: ln.producto || `SKU ${ln.id_producto}`,
          sucursalDestino: ln.laboratorio || "—",
          estado: itemEstado,
          totalSkus: 1,
          unidadesEnviadas: Number(ln.cantidad_enviada),
          unidadesRecibidas: recQty,
          unidadesSueltasEnviadas: Number(ln.unidades_sueltas_enviadas ?? 0),
          unidadesSueltasRecibidas: isReceived ? Number(ln.unidades_sueltas_recibidas ?? 0) : 0,
          fechaEnvio: e.fecha_envio,
          usuarioEnvio: e.operador_envio,
          usuarioRecepcion: e.operador_recepcion,
          tags: [ln.rubro || "SKU"],
          observacion: obsParts.join(" · "),
          isSubRow: true,
        };
      });

      const fakeEnvioRow: EnvioDbRow = {
        id_envio_global: e.id_envio_global,
        suc_origen_nombre: origenNombre,
        suc_destino_nombre: destinoNombre,
        fecha_envio: fechaEnvioTz,
        fecha_recepcion: fechaRecepTz,
        id_estado_plex: e.id_estado,
        estado,
        total_skus: lines.length,
        unidades_enviadas: unidadesEnviadas,
        unidades_recibidas: unidadesRecibidas,
        operador_envio: e.operador_envio,
        operador_recepcion: e.operador_recepcion,
        descripcion: e.descripcion,
        auditado: estado === "Auditado",
        observacion_auditoria: null,
        sincronizado_en: nowIso,
      };

      return {
        id: nro,
        nroEnvio: nro,
        fechaRecepcion: e.fecha_recepcion ?? "",
        sucursalOrigen: fakeEnvioRow.suc_origen_nombre,
        sucursalDestino: fakeEnvioRow.suc_destino_nombre,
        sucursalOrigenRaw: e.origen_nombre?.trim() || fakeEnvioRow.suc_origen_nombre,
        sucursalDestinoRaw: e.destino_nombre?.trim() || fakeEnvioRow.suc_destino_nombre,
        estado,
        totalSkus: lines.length,
        unidadesEnviadas,
        unidadesRecibidas,
        fechaEnvio: e.fecha_envio,
        usuarioEnvio: e.operador_envio,
        usuarioRecepcion: e.operador_recepcion,
        tags: buildTags(fakeEnvioRow),
        observacion: e.descripcion,
        origenFiscal: e.origen_fiscal ?? null,
        subRows,
      };
    });

    // Persistir automaticamente en Supabase via RPC SECURITY DEFINER (solo funciona si el usuario es admin/mod)
    const syncRes = await syncPlexRowsToSupabase(enviosSyncPayload, lineasSyncPayload, abiertosActivos);

    return {
      rows,
      lastSyncedAt: nowIso,
      source: "plex",
      syncedToSupabase: syncRes.synced,
      syncError: syncRes.error,
    };
  } catch (err: any) {
    return {
      rows: [],
      lastSyncedAt: null,
      error: err?.toString?.() || "No se pudo conectar a Plex (172.30.40.62)",
    };
  }
}

export async function fetchInterfarmaciasMesActual(): Promise<{
  rows: InterfarmaciaRow[];
  lastSyncedAt: string | null;
  source?: "plex" | "supabase";
  syncedToSupabase?: boolean;
  syncError?: string;
  error?: string;
}> {
  const { prevMonthFirstDayStr, prevMonthIso } = getEffectiveSyncStartDate();

  // 1. En MiPlus Desktop (Tauri), leemos mes pasado + mes actual en vivo y persistimos en Supabase
  const plexRes = await fetchFromPlexTauri(prevMonthFirstDayStr);
  if (plexRes && !plexRes.error && plexRes.rows.length > 0) {
    return plexRes;
  }

  // 2. Fallback a Supabase: mes pasado + mes actual + abiertos/en transito pendientes
  const envios: EnvioDbRow[] = [];
  const PAGE = 1000;
  let includeRemitoCols = true;
  const ENVIOS_SELECT_FULL =
    "id_envio_global,suc_origen_nombre,suc_destino_nombre,fecha_envio,fecha_recepcion,id_estado_plex,estado,total_skus,unidades_enviadas,unidades_recibidas,operador_envio,operador_recepcion,descripcion,auditado,observacion_auditoria,origen_fiscal,sincronizado_en";
  const ENVIOS_SELECT_LEGACY =
    "id_envio_global,suc_origen_nombre,suc_destino_nombre,fecha_envio,fecha_recepcion,id_estado_plex,estado,total_skus,unidades_enviadas,unidades_recibidas,operador_envio,operador_recepcion,descripcion,auditado,observacion_auditoria,sincronizado_en";

  for (let from = 0; from < 10000; from += PAGE) {
    let { data, error } = await (supabase as any)
      .from("interfarmacias_envios")
      .select(includeRemitoCols ? ENVIOS_SELECT_FULL : ENVIOS_SELECT_LEGACY)
      .or(`fecha_envio.gte.${prevMonthIso},estado.in.("Abierto","En tránsito")`)
      .order("fecha_envio", { ascending: false })
      .range(from, from + PAGE - 1);

    if (error && includeRemitoCols && /origen_fiscal|does not exist|42703/i.test(error.message || "")) {
      includeRemitoCols = false;
      ({ data, error } = await (supabase as any)
        .from("interfarmacias_envios")
        .select(ENVIOS_SELECT_LEGACY)
        .or(`fecha_envio.gte.${prevMonthIso},estado.in.("Abierto","En tránsito")`)
        .order("fecha_envio", { ascending: false })
        .range(from, from + PAGE - 1));
    }

    if (error) {
      const combined = plexRes?.error
        ? `Plex: ${plexRes.error} · Supabase: ${error.message}`
        : error.message;
      return { rows: [], lastSyncedAt: null, error: combined };
    }
    const batch = (data ?? []) as EnvioDbRow[];
    envios.push(...batch);
    if (batch.length < PAGE) break;
  }

  if (envios.length === 0) {
    return { rows: [], lastSyncedAt: null };
  }

  // Traemos todas las lineas de los envios del mes en lotes por ID, paginando cada lote de a 1000
  // (PostgREST trunca en 1000 filas por consulta si no se usa .range()).
  const envioIds = envios.map((e) => e.id_envio_global);
  const lineasByEnvio = new Map<number, LineaDbRow[]>();
  const CHUNK = 200;
  const LINEAS_SELECT_FULL =
    "id_envio_global,orden,id_producto,ean,troquel,producto,laboratorio,rubro,cantidad_enviada,cantidad_recibida,unidades_sueltas_enviadas,unidades_sueltas_recibidas,precio_pvp,costo_ppp,lote_vto,lote_fecha_vto";
  const LINEAS_SELECT_LEGACY =
    "id_envio_global,orden,id_producto,ean,producto,laboratorio,rubro,cantidad_enviada,cantidad_recibida,costo_ppp,lote_vto,lote_fecha_vto";

  for (let i = 0; i < envioIds.length; i += CHUNK) {
    const slice = envioIds.slice(i, i + CHUNK);
    for (let from = 0; from < 20000; from += PAGE) {
      let { data, error } = await (supabase as any)
        .from("interfarmacias_lineas")
        .select(includeRemitoCols ? LINEAS_SELECT_FULL : LINEAS_SELECT_LEGACY)
        .in("id_envio_global", slice)
        .order("id_envio_global", { ascending: true })
        .order("orden", { ascending: true })
        .order("id_producto", { ascending: true })
        .range(from, from + PAGE - 1);

      if (error && includeRemitoCols && /troquel|precio_pvp|does not exist|42703/i.test(error.message || "")) {
        includeRemitoCols = false;
        ({ data, error } = await (supabase as any)
          .from("interfarmacias_lineas")
          .select(LINEAS_SELECT_LEGACY)
          .in("id_envio_global", slice)
          .order("id_envio_global", { ascending: true })
          .order("orden", { ascending: true })
          .order("id_producto", { ascending: true })
          .range(from, from + PAGE - 1));
      }

      if (error) {
        const combined = plexRes?.error
          ? `Plex: ${plexRes.error} · Supabase: ${error.message}`
          : error.message;
        return { rows: [], lastSyncedAt: null, error: combined };
      }
      const batch = (data ?? []) as LineaDbRow[];
      for (const ln of batch) {
        const list = lineasByEnvio.get(ln.id_envio_global) ?? [];
        list.push(ln);
        lineasByEnvio.set(ln.id_envio_global, list);
      }
      if (batch.length < PAGE) break;
    }
  }

  let lastSyncedAt: string | null = null;
  const rows: InterfarmaciaRow[] = envios.map((e) => {
    if (!lastSyncedAt || e.sincronizado_en > lastSyncedAt) {
      lastSyncedAt = e.sincronizado_en;
    }
    const nro = String(e.id_envio_global);
    const fechaEnvio = toLocalDateTimeString(e.fecha_envio);
    const fechaRecepcion = toLocalDateTimeString(e.fecha_recepcion);
    const lines = lineasByEnvio.get(e.id_envio_global) ?? [];

    const estadoFinal: EstadoInterfarmacia = e.auditado ? "Auditado" : e.estado;
    const isReceived =
      estadoFinal === "Recibido" || estadoFinal === "Con diferencia" || estadoFinal === "Auditado";

    const subRows: InterfarmaciaRow[] = lines.map((ln) => {
      const recQty =
        isReceived && ln.cantidad_recibida !== null ? Number(ln.cantidad_recibida) : null;
      const itemDiff = recQty !== null ? recQty - Number(ln.cantidad_enviada) : 0;
      const itemEstado: EstadoInterfarmacia =
        estadoFinal === "Abierto"
          ? "Abierto"
          : estadoFinal === "Anulado"
            ? "Anulado"
            : estadoFinal === "En tránsito"
              ? "En tránsito"
              : estadoFinal === "Auditado"
                ? "Auditado"
                : itemDiff !== 0
                  ? "Con diferencia"
                  : "Recibido";
      const obsParts: string[] = [];
      if (estadoFinal === "Abierto") {
        obsParts.push("F10 sin F12 (sin egreso de stock)");
      }
      if (isReceived && itemDiff !== 0) {
        obsParts.push(`Diferencia ${itemDiff > 0 ? `+${itemDiff}` : itemDiff} u. en envío ${nro}`);
      }
      if (ln.lote_vto) obsParts.push(`Lote ${ln.lote_vto}`);
      if (ln.lote_fecha_vto) obsParts.push(`Vto ${ln.lote_fecha_vto}`);

      return {
        id: `${nro}::${ln.id_producto}-${ln.orden}`,
        nroEnvio: ln.ean || String(ln.id_producto),
        idProducto: String(ln.id_producto),
        troquel: (ln.troquel || "").trim(),
        precioPvp: Number(ln.precio_pvp ?? 0),
        costoPPP: Number(ln.costo_ppp ?? 0),
        fechaRecepcion: ln.rubro || "—",
        sucursalOrigen: ln.producto,
        sucursalDestino: ln.laboratorio || "—",
        estado: itemEstado,
        totalSkus: 1,
        unidadesEnviadas: Number(ln.cantidad_enviada),
        unidadesRecibidas: recQty,
        unidadesSueltasEnviadas: Number(ln.unidades_sueltas_enviadas ?? 0),
        unidadesSueltasRecibidas: isReceived ? Number(ln.unidades_sueltas_recibidas ?? 0) : 0,
        fechaEnvio,
        usuarioEnvio: e.operador_envio ?? "",
        usuarioRecepcion: e.operador_recepcion,
        tags: [ln.rubro || "SKU"],
        observacion: obsParts.join(" · "),
        isSubRow: true,
      };
    });

    return {
      id: nro,
      nroEnvio: nro,
      fechaRecepcion,
      sucursalOrigen: cleanBranchName(e.suc_origen_nombre, 0),
      sucursalDestino: cleanBranchName(e.suc_destino_nombre, 0),
      estado: estadoFinal,
      totalSkus: e.total_skus,
      unidadesEnviadas: Number(e.unidades_enviadas),
      unidadesRecibidas:
        isReceived && e.unidades_recibidas !== null ? Number(e.unidades_recibidas) : null,
      fechaEnvio,
      usuarioEnvio: e.operador_envio ?? "",
      usuarioRecepcion: e.operador_recepcion,
      tags: buildTags(e),
      observacion: e.observacion_auditoria || e.descripcion || "",
      origenFiscal: e.origen_fiscal ?? null,
      subRows,
    };
  });

  return { rows, lastSyncedAt };
}

export async function markInterfarmaciasAudited(ids: string[], userId?: string): Promise<boolean> {
  const numericIds = ids
    .filter((id) => !id.includes("::"))
    .map((id) => Number(id))
    .filter((n) => Number.isFinite(n));
  if (numericIds.length === 0) return true;

  const { error } = await (supabase as any)
    .from("interfarmacias_envios")
    .update({
      auditado: true,
      auditado_por: userId ?? null,
      auditado_en: new Date().toISOString(),
      estado: "Auditado",
    })
    .in("id_envio_global", numericIds);

  return !error;
}

function normalizeBranchKey(name: string): string {
  return (name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/^(NVA|CBA)\s*-\s*/i, "")
    .replace(/^FARMACIA\s+/i, "")
    .trim();
}

export interface InterfarmaciasStatusSummary {
  counts: Record<EstadoInterfarmacia, number>;
  total: number;
  error?: string;
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  if (code === "PGRST202" || code === "42883") return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    msg.includes("get_interfarmacias_status_summary") &&
    (msg.includes("could not find") || msg.includes("does not exist"))
  );
}

/**
 * Resumen liviano de estados de Interfarmacias del mes en curso para el widget del Dashboard.
 * Usa RPC SQL agregado (`get_interfarmacias_status_summary`) y mantiene fallback paginado
 * si la función todavía no está desplegada en la base de datos.
 */
export async function fetchInterfarmaciasStatusSummary(
  branchName?: string | null
): Promise<InterfarmaciasStatusSummary> {
  const counts: Record<EstadoInterfarmacia, number> = {
    "Abierto": 0,
    "En tránsito": 0,
    "Recibido": 0,
    "Con diferencia": 0,
    "Auditado": 0,
    "Anulado": 0,
  };

  const { prevMonthIso } = getEffectiveSyncStartDate();
  const normTarget = normalizeBranchKey(branchName || "");
  const filterByBranch = Boolean(normTarget && normTarget !== "CASA CENTRAL");

  // 1. Camino optimizado vía RPC SQL agregado (6 filas en lugar de paginar hasta 10.000 cabeceras)
  const { data: rpcData, error: rpcError } = await (supabase as any).rpc(
    "get_interfarmacias_status_summary",
    {
      p_desde: prevMonthIso,
      p_sucursal: filterByBranch ? branchName!.trim() : null,
    }
  );

  if (!rpcError && Array.isArray(rpcData)) {
    let total = 0;
    for (const row of rpcData as Array<{ estado?: string | null; total?: number | string | null }>) {
      const estado = row?.estado as EstadoInterfarmacia | undefined;
      if (estado && estado in counts) {
        const amount = Number(row.total) || 0;
        counts[estado] += amount;
        total += amount;
      }
    }
    return { counts, total };
  }

  if (rpcError && !isMissingRpcError(rpcError)) {
    return { counts, total: 0, error: rpcError.message };
  }

  // 2. Fallback seguro al método paginado existente si el RPC todavía no existe en la base

  // Consulta liviana directa a cabeceras (mes pasado + mes actual + abiertos/en transito)
  const PAGE = 1000;
  let total = 0;
  for (let from = 0; from < 10000; from += PAGE) {
    const { data, error } = await (supabase as any)
      .from("interfarmacias_envios")
      .select("suc_origen_nombre,suc_destino_nombre,estado,auditado")
      .or(`fecha_envio.gte.${prevMonthIso},estado.in.("Abierto","En tránsito")`)
      .range(from, from + PAGE - 1);

    if (error) {
      return { counts, total: 0, error: error.message };
    }

    const batch = (data ?? []) as Array<{
      suc_origen_nombre: string;
      suc_destino_nombre: string;
      estado: EstadoInterfarmacia;
      auditado: boolean;
    }>;

    for (const row of batch) {
      if (filterByBranch) {
        const orig = normalizeBranchKey(row.suc_origen_nombre);
        const dest = normalizeBranchKey(row.suc_destino_nombre);
        if (orig !== normTarget && dest !== normTarget) continue;
      }
      const estado: EstadoInterfarmacia = row.auditado ? "Auditado" : row.estado;
      if (estado in counts) {
        counts[estado] += 1;
        total += 1;
      }
    }

    if (batch.length < PAGE) break;
  }

  return { counts, total };
}
