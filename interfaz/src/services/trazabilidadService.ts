import { supabase } from "@/integrations/supabase/client";
import { isTauriEnvironment } from "@/services/mysqlTauriBridge";
import { getSessionToken } from "@/services/vault";

// ── Tipos públicos ───────────────────────────────────────

/** Una serie (unidad trazada) de un SKU en una sucursal. */
export type TrazabilidadSerieRow = {
  serie: string;
  lote: string;
  /** YYYY-MM-DD */
  vencimiento: string | null;
  estado: string;
  gtin: string;
  proveedor: string;
  cuitProveedor: string;
  factura: string;
  remito: string;
  /** YYYY-MM-DD */
  fechaRecepcion: string | null;
};

/**
 * Fila padre por sucursal + SKU. Las filas hijas (series) reusan la misma forma
 * (copian los datos del SKU para que filtros y orden funcionen) y llevan `serie`.
 */
export type TrazabilidadSkuRow = {
  id: string;
  sucursalId: number;
  sucursal: string;
  idProducto: string;
  troquel: string;
  ean: string;
  descripcion: string;
  laboratorio: string;
  rubro: string;
  stockPlex: number;
  seriesHabilitadas: number;
  diferencia: number;
  seriesInhabilitadas: number;
  seriesPendientes: number;
  seriesDispensadas: number;
  totalHistorico: number;
  costo: number;
  pvp: number;
  subtotalCosto: number;
  subtotalPvp: number;
  /** Texto en minúsculas para la búsqueda global (incluye series y lotes). */
  searchText: string;
  isSubRow?: boolean;
  serie?: TrazabilidadSerieRow;
  subRows?: TrazabilidadSkuRow[];
};

export type TrazabilidadSucursalError = {
  sucursalId: number;
  sucursal: string;
  ultimoIntento: string | null;
};

export type TrazabilidadFetchResult = {
  rows: TrazabilidadSkuRow[];
  lastSyncedAt: string | null;
  sucursalesConError: TrazabilidadSucursalError[];
  /** Las tablas todavía no existen en el servidor. */
  notReady?: boolean;
  error?: string;
};

export type TrazabilidadSyncResult = {
  ok: boolean;
  /** No se ejecutó porque no estamos en la app de escritorio. */
  skipped?: boolean;
  notReady?: boolean;
  skus: number;
  series: number;
  sucursalesOk: number;
  sucursalesError: string[];
  error?: string;
};

// ── Tipos crudos (contrato Rust, snake_case) ─────────────

type SkuTrazableCrudo = {
  sucursal_id: number;
  sucursal_sigla: string;
  sucursal_nombre: string;
  id_producto: number;
  troquel: string;
  ean: string;
  descripcion: string;
  laboratorio: string;
  rubro: string;
  pvp: number;
  costo: number;
  stock_plex: number;
  series_habilitadas: number;
  series_inhabilitadas: number;
  series_pendientes: number;
  series_dispensadas: number;
  total_series_historico: number;
};

type SerieTrazableCruda = {
  sucursal_id: number;
  id_producto: number;
  serie: string;
  lote: string;
  vencimiento: string | null;
  estado: string;
  gtin: string;
  proveedor: string;
  cuit_proveedor: string;
  factura: string;
  remito: string;
  fecha_recepcion: string | null;
};

type SucursalTrazableError = { sucursal_id: number; sucursal_nombre: string; error: string };

type ResultadoTrazablesMysql = {
  skus: SkuTrazableCrudo[];
  series: SerieTrazableCruda[];
  sucursales_ok: number[];
  sucursales_error: SucursalTrazableError[];
};

type SkuDbRow = SkuTrazableCrudo & { diferencia: number | null; sincronizado_en: string | null };
type SerieDbRow = SerieTrazableCruda;
type SyncSucursalDbRow = {
  sucursal_id: number;
  sucursal_nombre: string | null;
  ultimo_ok: string | null;
  ultimo_error: string | null;
  ultimo_intento: string | null;
};

const SKU_COLUMNS =
  "sucursal_id,sucursal_sigla,sucursal_nombre,id_producto,troquel,ean,descripcion,laboratorio,rubro,pvp,costo,stock_plex,series_habilitadas,series_inhabilitadas,series_pendientes,series_dispensadas,total_series_historico,diferencia,sincronizado_en";
const SERIE_COLUMNS =
  "sucursal_id,id_producto,serie,lote,vencimiento,estado,gtin,proveedor,cuit_proveedor,factura,remito,fecha_recepcion";
const SYNC_COLUMNS = "sucursal_id,sucursal_nombre,ultimo_ok,ultimo_error,ultimo_intento";

// ── Helpers ──────────────────────────────────────────────

const ROMANS = new Set(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "CBA", "NVA"]);
const SMALL_WORDS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y"]);

/** Mismo criterio que Interfarmacias, para que la normalización por sucursal (RLS) coincida. */
function cleanBranchName(raw: string | null | undefined, sucId: number): string {
  if (!raw || !raw.trim()) return `Sucursal #${sucId}`;
  const stripped = raw
    .trim()
    .replace(/^NVA\s+BS\s+AS\s*-\s*/i, "NVA - ")
    .replace(/^(?:Z\s+)?(?:BS\s+AS|GBA|INT)\s*-\s*/i, "")
    .replace(/^CBA\s*-\s*/i, "CBA - ");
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

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v).trim();
}

function dateOnly(v: string | null | undefined): string | null {
  const s = str(v);
  return s ? s.slice(0, 10) : null;
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  if (code === "42P01" || code === "PGRST205") return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    msg.includes("trazables_") &&
    (msg.includes("does not exist") || msg.includes("could not find the table") || msg.includes("schema cache"))
  );
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  if (code === "PGRST202" || code === "42883") return true;
  const msg = String(err.message || "").toLowerCase();
  return msg.includes("sincronizar_trazables_lote") && (msg.includes("could not find") || msg.includes("does not exist"));
}

type PagedResult<T> = { rows: T[]; error?: { code?: string; message?: string } };

/** Lee una tabla completa de a 1000 filas (con hasta 4 páginas en paralelo). */
async function fetchAllPaged<T>(table: string, columns: string, orderBy: string[]): Promise<PagedResult<T>> {
  const PAGE = 1000;
  const MAX_ROWS = 500_000;
  const CONCURRENCY = 4;

  const pageQuery = (from: number, withCount = false) => {
    let q = (supabase as any).from(table).select(columns, withCount ? { count: "exact" } : undefined);
    for (const col of orderBy) q = q.order(col, { ascending: true });
    return q.range(from, from + PAGE - 1);
  };

  const first = await pageQuery(0, true);
  if (first.error) return { rows: [], error: first.error };
  const rows: T[] = [...((first.data ?? []) as T[])];
  const total: number | null = typeof first.count === "number" ? first.count : null;

  if (total !== null) {
    const offsets: number[] = [];
    for (let from = PAGE; from < Math.min(total, MAX_ROWS); from += PAGE) offsets.push(from);
    for (let i = 0; i < offsets.length; i += CONCURRENCY) {
      const batch = await Promise.all(offsets.slice(i, i + CONCURRENCY).map((from) => pageQuery(from)));
      for (const res of batch) {
        if (res.error) return { rows: [], error: res.error };
        rows.push(...((res.data ?? []) as T[]));
      }
    }
    return { rows };
  }

  // Sin conteo: paginado secuencial hasta una página incompleta.
  if (rows.length < PAGE) return { rows };
  for (let from = PAGE; from < MAX_ROWS; from += PAGE) {
    const res = await pageQuery(from);
    if (res.error) return { rows: [], error: res.error };
    const batch = (res.data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return { rows };
}

// ── Lectura ──────────────────────────────────────────────

export async function fetchTrazabilidad(): Promise<TrazabilidadFetchResult> {
  const empty: TrazabilidadFetchResult = { rows: [], lastSyncedAt: null, sucursalesConError: [] };

  const [skusRes, seriesRes, syncRes] = await Promise.all([
    fetchAllPaged<SkuDbRow>("trazables_skus", SKU_COLUMNS, ["sucursal_id", "id_producto"]),
    fetchAllPaged<SerieDbRow>("trazables_series", SERIE_COLUMNS, ["sucursal_id", "id_producto", "serie"]),
    fetchAllPaged<SyncSucursalDbRow>("trazables_sync_sucursal", SYNC_COLUMNS, ["sucursal_id"]),
  ]);

  const firstError = skusRes.error ?? seriesRes.error ?? syncRes.error;
  if (firstError) {
    if (isMissingTableError(firstError)) return { ...empty, notReady: true };
    return { ...empty, error: firstError.message || "Error al leer trazabilidad" };
  }

  const seriesByKey = new Map<string, SerieDbRow[]>();
  for (const s of seriesRes.rows) {
    const key = `${s.sucursal_id}:${s.id_producto}`;
    const list = seriesByKey.get(key);
    if (list) list.push(s);
    else seriesByKey.set(key, [s]);
  }

  const nameBySucursal = new Map<number, string>();
  for (const s of syncRes.rows) {
    if (s.sucursal_nombre) nameBySucursal.set(Number(s.sucursal_id), s.sucursal_nombre);
  }

  let maxSincronizado: string | null = null;

  const rows: TrazabilidadSkuRow[] = skusRes.rows.map((r) => {
    const sucursalId = Number(r.sucursal_id);
    const idProducto = str(r.id_producto);
    const key = `${sucursalId}:${idProducto}`;
    const stockPlex = num(r.stock_plex);
    const seriesHabilitadas = num(r.series_habilitadas);
    const costo = num(r.costo);
    const pvp = num(r.pvp);
    const sucursal = str(r.sucursal_nombre) || nameBySucursal.get(sucursalId) || `Sucursal #${sucursalId}`;
    if (r.sincronizado_en && (!maxSincronizado || r.sincronizado_en > maxSincronizado)) {
      maxSincronizado = r.sincronizado_en;
    }

    const parent: TrazabilidadSkuRow = {
      id: key,
      sucursalId,
      sucursal,
      idProducto,
      troquel: str(r.troquel),
      ean: str(r.ean),
      descripcion: str(r.descripcion) || `SKU ${idProducto}`,
      laboratorio: str(r.laboratorio),
      rubro: str(r.rubro),
      stockPlex,
      seriesHabilitadas,
      diferencia: r.diferencia !== null && r.diferencia !== undefined ? num(r.diferencia) : stockPlex - seriesHabilitadas,
      seriesInhabilitadas: num(r.series_inhabilitadas),
      seriesPendientes: num(r.series_pendientes),
      seriesDispensadas: num(r.series_dispensadas),
      totalHistorico: num(r.total_series_historico),
      costo,
      pvp,
      subtotalCosto: stockPlex * costo,
      subtotalPvp: stockPlex * pvp,
      searchText: "",
    };

    const series = seriesByKey.get(key) ?? [];
    const searchParts = [parent.descripcion, parent.ean, parent.troquel, idProducto, parent.laboratorio, parent.sucursal];
    parent.subRows = series.map((s) => {
      const serie: TrazabilidadSerieRow = {
        serie: str(s.serie),
        lote: str(s.lote),
        vencimiento: dateOnly(s.vencimiento),
        estado: str(s.estado),
        gtin: str(s.gtin),
        proveedor: str(s.proveedor),
        cuitProveedor: str(s.cuit_proveedor),
        factura: str(s.factura),
        remito: str(s.remito),
        fechaRecepcion: dateOnly(s.fecha_recepcion),
      };
      searchParts.push(serie.serie, serie.lote);
      return {
        ...parent,
        id: `${key}::${serie.serie}`,
        subRows: undefined,
        isSubRow: true,
        serie,
      };
    });
    parent.searchText = searchParts.join(" ").toLowerCase();
    return parent;
  });

  let lastSyncedAt: string | null = null;
  const sucursalesConError: TrazabilidadSucursalError[] = [];
  for (const s of syncRes.rows) {
    if (s.ultimo_ok && (!lastSyncedAt || s.ultimo_ok > lastSyncedAt)) lastSyncedAt = s.ultimo_ok;
    const failedLast = Boolean(s.ultimo_error) && (!s.ultimo_ok || (s.ultimo_intento ?? "") > s.ultimo_ok);
    if (failedLast) {
      sucursalesConError.push({
        sucursalId: Number(s.sucursal_id),
        sucursal: str(s.sucursal_nombre) || `Sucursal #${s.sucursal_id}`,
        ultimoIntento: s.ultimo_intento,
      });
    }
  }

  return { rows, lastSyncedAt: lastSyncedAt ?? maxSincronizado, sucursalesConError };
}

// ── Sincronización (solo app de escritorio) ──────────────

const SKU_CHUNK = 250;
const SERIE_CHUNK = 500;

/**
 * Lee la trazabilidad de cada sucursal desde la app de escritorio y la sube al servidor.
 *
 * Por sucursal OK: la primera llamada lleva `p_sucursal_ids = [id]` (borra su snapshot
 * anterior y marca el sync); las siguientes llevan `p_sucursal_ids = []` y solo agregan
 * filas. Primero van todos los lotes de SKUs y después los de series, para que una serie
 * nunca llegue antes que su SKU. Los errores por sucursal viajan en la primera llamada.
 */
export async function syncTrazablesDesdePlex(): Promise<TrazabilidadSyncResult> {
  const base: TrazabilidadSyncResult = { ok: false, skus: 0, series: 0, sucursalesOk: 0, sucursalesError: [] };
  if (!isTauriEnvironment()) return { ...base, skipped: true };

  let res: ResultadoTrazablesMysql;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const password = await getSessionToken();
    res = await invoke<ResultadoTrazablesMysql>("cargar_trazables_plex", { sucursalIds: null, password });
  } catch (err: any) {
    return { ...base, error: err?.toString?.() || "No se pudo leer la trazabilidad de las sucursales" };
  }

  const okIds = Array.from(new Set((res.sucursales_ok ?? []).map(Number)));
  const errores = (res.sucursales_error ?? []).map((e) => ({
    sucursal_id: e.sucursal_id,
    sucursal_nombre: cleanBranchName(e.sucursal_nombre, e.sucursal_id),
    error: str(e.error),
  }));

  const skusBySuc = new Map<number, Array<Record<string, unknown>>>();
  for (const s of res.skus ?? []) {
    const list = skusBySuc.get(s.sucursal_id) ?? [];
    list.push({ ...s, sucursal_nombre: cleanBranchName(s.sucursal_nombre, s.sucursal_id) });
    skusBySuc.set(s.sucursal_id, list);
  }
  const seriesBySuc = new Map<number, SerieTrazableCruda[]>();
  for (const s of res.series ?? []) {
    const list = seriesBySuc.get(s.sucursal_id) ?? [];
    list.push(s);
    seriesBySuc.set(s.sucursal_id, list);
  }

  type Call = { p_sucursal_ids: number[]; p_skus: unknown[]; p_series: unknown[]; p_errores: unknown[] };
  const calls: Call[] = [];
  for (const sucId of okIds) {
    const skus = skusBySuc.get(sucId) ?? [];
    const series = seriesBySuc.get(sucId) ?? [];
    const sucCalls: Call[] = [];
    for (let i = 0; i < skus.length; i += SKU_CHUNK) {
      sucCalls.push({ p_sucursal_ids: [], p_skus: skus.slice(i, i + SKU_CHUNK), p_series: [], p_errores: [] });
    }
    for (let i = 0; i < series.length; i += SERIE_CHUNK) {
      sucCalls.push({ p_sucursal_ids: [], p_skus: [], p_series: series.slice(i, i + SERIE_CHUNK), p_errores: [] });
    }
    // Sucursal sin trazables: igual hay que vaciar su snapshot y registrar el sync OK.
    if (sucCalls.length === 0) sucCalls.push({ p_sucursal_ids: [], p_skus: [], p_series: [], p_errores: [] });
    sucCalls[0].p_sucursal_ids = [sucId];
    calls.push(...sucCalls);
  }
  if (errores.length > 0) {
    if (calls.length > 0) calls[0].p_errores = errores;
    else calls.push({ p_sucursal_ids: [], p_skus: [], p_series: [], p_errores: errores });
  }

  for (const call of calls) {
    const { error } = await (supabase as any).rpc("sincronizar_trazables_lote", call);
    if (error) {
      return {
        ...base,
        notReady: isMissingRpcError(error) || isMissingTableError(error),
        error: error.message || "No se pudo guardar la trazabilidad en el servidor",
      };
    }
  }

  return {
    ok: true,
    skus: (res.skus ?? []).length,
    series: (res.series ?? []).length,
    sucursalesOk: okIds.length,
    sucursalesError: errores.map((e) => e.sucursal_nombre),
  };
}
