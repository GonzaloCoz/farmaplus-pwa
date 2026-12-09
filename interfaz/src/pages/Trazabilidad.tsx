"use client";

import { startTransition, useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  useDataTable,
  DataTable,
  DataTableColumnHeader,
  DataTableTitle,
  DataTableSearch,
  DataTableFilters,
  DataTableFilterChips,
  DataTableViewOptions,
  DataTablePagination,
  rowActionsColumn,
  type ColumnDef,
} from "@/components/ui/data-table";
import { MenuItem } from "@/components/ui/menu-item";
import { Tooltip, TooltipGroup } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Badge, type BadgeColor } from "@/components/ui/badge";
import { HugeiconsIcon } from "@hugeicons/react";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import DatabaseSync01Icon from "@hugeicons/core-free-icons/DatabaseSync01Icon";
import Xls01Icon from "@hugeicons/core-free-icons/Xls01Icon";
import * as XLSX from "xlsx";
import { useIcons } from "@/lib/icon-context";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/notifications";
import { useUser } from "@/contexts/UserContext";
import { isTauriEnvironment } from "@/services/mysqlTauriBridge";
import {
  fetchTrazabilidad,
  syncTrazablesDesdePlex,
  type TrazabilidadSkuRow,
  type TrazabilidadSucursalError,
} from "@/services/trazabilidadService";

// ── Formatos ─────────────────────────────────────────────

const ARS_FORMAT = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const NUM_FORMAT = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });

const formatArs = (v: number) => ARS_FORMAT.format(v);
const formatNum = (v: number) => NUM_FORMAT.format(v);
const formatSigned = (v: number) => (v > 0 ? `+${formatNum(v)}` : formatNum(v));

/** YYYY-MM-DD → dd/mm/yyyy (sin pasar por Date para no correr el día por huso horario). */
function formatDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function daysUntil(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return Number.POSITIVE_INFINITY;
  const target = Date.UTC(y, m - 1, d);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86_400_000);
}

function formatSyncedAt(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" });
  const time = d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${date} · ${time}`;
}

function estadoColor(estado: string): BadgeColor {
  const e = estado.toLowerCase();
  if (e.startsWith("inhab")) return "red";
  if (e.startsWith("habil") || e.includes("stock") || e.includes("disponible")) return "green";
  if (e.includes("pend")) return "amber";
  if (e.includes("dispens") || e.includes("vend")) return "blue";
  return "gray";
}

function distinctOptions(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, "es"))
    .map((value) => ({ value, label: value }));
}

function formatRowContext(item: TrazabilidadSkuRow): string {
  if (item.serie) {
    const s = item.serie;
    return [
      `${item.descripcion} (EAN ${item.ean || "—"}) · ${item.sucursal}`,
      `Serie ${s.serie} | Lote ${s.lote || "—"} | Vto ${formatDay(s.vencimiento) || "—"} | Estado: ${s.estado || "—"}`,
      `Proveedor: ${s.proveedor || "—"}${s.factura ? ` | Factura ${s.factura}` : ""}${s.remito ? ` | Remito ${s.remito}` : ""}${s.fechaRecepcion ? ` | Recepción ${formatDay(s.fechaRecepcion)}` : ""}`,
    ].join("\n");
  }
  return [
    `${item.descripcion} (EAN ${item.ean || "—"} · Troquel ${item.troquel || "—"}) · ${item.sucursal}`,
    `Stock: ${formatNum(item.stockPlex)} | Series habilitadas: ${item.seriesHabilitadas} | Diferencia: ${formatSigned(item.diferencia)}`,
    `Inhabilitadas: ${item.seriesInhabilitadas} | Pendientes: ${item.seriesPendientes} | Valorizado PVP: ${formatArs(item.subtotalPvp)}`,
  ].join("\n");
}

// ── Celdas ───────────────────────────────────────────────

function DiferenciaBadge({ value }: { value: number }) {
  if (value === 0) return <span className="tabular-nums text-muted-foreground">0</span>;
  return (
    <Badge color={value > 0 ? "red" : "amber"} className="tabular-nums">
      {formatSigned(value)}
    </Badge>
  );
}

function VencimientoCell({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  const days = daysUntil(value);
  const label = formatDay(value);
  if (days < 0) {
    return (
      <Tooltip content="Vencido" side="top" hoverable={false}>
        <Badge variant="ghost" color="red" className="tabular-nums">
          {label}
        </Badge>
      </Tooltip>
    );
  }
  if (days < 90) {
    return (
      <Tooltip content={days === 0 ? "Vence hoy" : `Vence en ${days} días`} side="top" hoverable={false}>
        <Badge variant="ghost" color="amber" className="tabular-nums">
          {label}
        </Badge>
      </Tooltip>
    );
  }
  return <span className="tabular-nums">{label}</span>;
}

const Muted = ({ children }: { children?: ReactNode }) => (
  <span className="text-muted-foreground">{children ?? "—"}</span>
);

// ── Página ───────────────────────────────────────────────

export default function Trazabilidad() {
  const { user } = useUser();
  const isBranch = user?.role === "branch";
  const canSync = isTauriEnvironment() && !isBranch;

  const [rows, setRows] = useState<TrazabilidadSkuRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [sucursalesConError, setSucursalesConError] = useState<TrazabilidadSucursalError[]>([]);
  const [notReady, setNotReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [soloDiferencias, setSoloDiferencias] = useState(false);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    const res = await fetchTrazabilidad();
    startTransition(() => {
      if (res.error) {
        setLoadError("No se pudieron cargar los datos de trazabilidad.");
      } else {
        setRows(res.rows);
        setLastSyncedAt(res.lastSyncedAt);
        setSucursalesConError(res.sucursalesConError);
        setNotReady(Boolean(res.notReady));
        setLoadError(null);
      }
      setLoading(false);
    });
    if (manual) {
      if (res.error) notify.error("Error al actualizar", "No se pudieron cargar los datos. Intentá nuevamente.");
      else if (res.notReady) notify.info("Sin datos todavía", "La trazabilidad aún no está disponible en el servidor.");
      else notify.success("Trazabilidad actualizada", `Se cargaron ${res.rows.length.toLocaleString("es-AR")} productos.`);
    }
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    const res = await syncTrazablesDesdePlex();
    if (res.ok) {
      notify.success(
        "Trazabilidad sincronizada",
        `${res.skus.toLocaleString("es-AR")} productos y ${res.series.toLocaleString("es-AR")} series de ${res.sucursalesOk} sucursales.`
      );
      if (res.sucursalesError.length > 0) {
        notify.warning(
          "Sucursales sin respuesta",
          `No se pudo leer: ${res.sucursalesError.slice(0, 5).join(", ")}${res.sucursalesError.length > 5 ? ` y ${res.sucursalesError.length - 5} más` : ""}.`
        );
      }
    } else if (!res.skipped) {
      console.error("[Trazabilidad] Error al sincronizar:", res.error);
      notify.error(
        "No se pudo sincronizar",
        res.notReady
          ? "El servidor todavía no está preparado para recibir la trazabilidad."
          : "Revisá la conexión con las sucursales e intentá nuevamente."
      );
    }
    await load(false);
    setSyncing(false);
  }, [load]);

  const data = useMemo(
    () => (soloDiferencias ? rows.filter((r) => r.diferencia !== 0) : rows),
    [rows, soloDiferencias]
  );

  const filterOptions = useMemo(
    () => ({
      sucursal: distinctOptions(rows.map((r) => r.sucursal)),
      laboratorio: distinctOptions(rows.map((r) => r.laboratorio)),
      rubro: distinctOptions(rows.map((r) => r.rubro)),
    }),
    [rows]
  );

  const icons = useIcons();
  const RotateIcon = icons["rotate-ccw"];

  const columns = useMemo<ColumnDef<TrazabilidadSkuRow>[]>(
    () => [
      {
        accessorKey: "sucursal",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Sucursal" />,
        cell: ({ row }) =>
          row.original.serie ? (
            <span className="tabular-nums">{row.original.serie.serie}</span>
          ) : (
            <span className="truncate">{row.original.sucursal}</span>
          ),
        enableHiding: false,
        enableColumnFilter: !isBranch,
        meta: {
          label: "Sucursal",
          lines: 1,
          className: "min-w-44",
          filter: isBranch ? false : { type: "options", options: filterOptions.sucursal },
        },
      },
      {
        accessorKey: "descripcion",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Producto" />,
        cell: ({ row }) => {
          const s = row.original.serie;
          if (s) {
            return (
              <span className="flex min-w-0 items-baseline gap-2" title={s.cuitProveedor ? `CUIT ${s.cuitProveedor}` : undefined}>
                <span className="truncate">{s.proveedor || "Sin proveedor"}</span>
                {s.cuitProveedor && <span className="shrink-0 tabular-nums text-muted-foreground">{s.cuitProveedor}</span>}
              </span>
            );
          }
          const code = [row.original.ean, row.original.troquel ? `T ${row.original.troquel}` : ""].filter(Boolean).join(" · ");
          return (
            <span className="flex min-w-0 items-baseline gap-2" title={row.original.descripcion}>
              <span className="truncate">{row.original.descripcion}</span>
              {code && <span className="shrink-0 tabular-nums text-muted-foreground">{code}</span>}
            </span>
          );
        },
        enableHiding: false,
        meta: { label: "Producto", lines: 1, className: "w-full min-w-72", filter: false },
      },
      {
        accessorKey: "laboratorio",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Laboratorio" />,
        cell: ({ row }) =>
          row.original.serie ? (
            row.original.serie.lote ? (
              <span className="tabular-nums">Lote {row.original.serie.lote}</span>
            ) : (
              <Muted>Sin lote</Muted>
            )
          ) : (
            <span className="truncate">{row.original.laboratorio || "—"}</span>
          ),
        meta: {
          label: "Laboratorio",
          lines: 1,
          className: "min-w-40",
          filter: { type: "options", options: filterOptions.laboratorio },
        },
      },
      {
        accessorKey: "rubro",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Rubro" />,
        cell: ({ row }) => (row.original.serie ? <Muted /> : row.original.rubro || <Muted />),
        meta: {
          label: "Rubro",
          lines: 1,
          className: "min-w-32",
          filter: { type: "options", options: filterOptions.rubro },
        },
      },
      {
        accessorKey: "stockPlex",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Stock" />,
        cell: ({ row }) =>
          row.original.serie ? (
            <VencimientoCell value={row.original.serie.vencimiento} />
          ) : (
            <span className="tabular-nums">{formatNum(row.original.stockPlex)}</span>
          ),
        meta: { label: "Stock", className: "min-w-28 tabular-nums whitespace-nowrap" },
      },
      {
        accessorKey: "seriesHabilitadas",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Series hab." />,
        cell: ({ row }) =>
          row.original.serie ? (
            row.original.serie.estado ? (
              <Badge variant="ghost" color={estadoColor(row.original.serie.estado)}>
                {row.original.serie.estado}
              </Badge>
            ) : (
              <Muted />
            )
          ) : (
            <span className="tabular-nums">{formatNum(row.original.seriesHabilitadas)}</span>
          ),
        meta: { label: "Series hab.", className: "min-w-32 tabular-nums whitespace-nowrap" },
      },
      {
        accessorKey: "diferencia",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Diferencia" />,
        cell: ({ row }) =>
          row.original.serie ? (
            row.original.serie.fechaRecepcion ? (
              <span className="tabular-nums" title="Recepción">
                {formatDay(row.original.serie.fechaRecepcion)}
              </span>
            ) : (
              <Muted />
            )
          ) : (
            <DiferenciaBadge value={row.original.diferencia} />
          ),
        meta: { label: "Diferencia", className: "min-w-28 tabular-nums whitespace-nowrap" },
      },
      {
        id: "inhabPend",
        accessorFn: (r) => r.seriesInhabilitadas + r.seriesPendientes,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Inhab. / Pend." />,
        cell: ({ row }) => {
          const s = row.original.serie;
          if (s) {
            return s.factura ? (
              <span className="tabular-nums" title={s.remito ? `Remito ${s.remito}` : undefined}>
                {s.factura}
              </span>
            ) : (
              <Muted />
            );
          }
          const { seriesInhabilitadas: inh, seriesPendientes: pen } = row.original;
          return (
            <span className="tabular-nums">
              <span className={cn(inh === 0 && "text-muted-foreground")}>{inh}</span>
              <span className="text-muted-foreground"> / </span>
              <span className={cn(pen === 0 && "text-muted-foreground")}>{pen}</span>
            </span>
          );
        },
        meta: { label: "Inhab. / Pend.", className: "min-w-32 tabular-nums whitespace-nowrap", filter: false },
      },
      {
        accessorKey: "subtotalPvp",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Valorizado PVP" />,
        cell: ({ row }) =>
          row.original.serie ? (
            <Muted>{row.original.serie.gtin || "—"}</Muted>
          ) : (
            <span className="tabular-nums">{formatArs(row.original.subtotalPvp)}</span>
          ),
        meta: { label: "Valorizado PVP", className: "min-w-36 tabular-nums whitespace-nowrap" },
      },
      rowActionsColumn<TrazabilidadSkuRow>((row) => {
        const item = row.original;
        const copyLabel = item.serie ? "Copiar serie" : "Copiar EAN";
        const copyValue = item.serie ? item.serie.serie : item.ean || item.idProducto;
        return (
          <>
            <MenuItem
              index={0}
              label="Copiar contexto"
              onSelect={() => {
                navigator.clipboard?.writeText(formatRowContext(item));
                notify.success("Contexto copiado", "Listo para pegar en el chat interno.");
              }}
            />
            <MenuItem index={1} label={copyLabel} onSelect={() => navigator.clipboard?.writeText(copyValue)} />
          </>
        );
      }),
    ],
    [filterOptions, isBranch]
  );

  const table = useDataTable({
    data,
    columns,
    pageSize: 20,
    getRowId: (row) => row.id,
    getSubRows: (row) => row.subRows,
    filterFromLeafRows: false,
    maxLeafRowFilterDepth: 0,
    globalFilterFn: (row, columnId, search) => {
      const query = (typeof search === "string" ? search : search?.query ?? "").trim().toLowerCase();
      if (!query) return true;
      if (typeof search === "object" && search?.column) {
        if (search.column !== columnId) return false;
        return String(row.getValue(columnId) ?? "").toLowerCase().includes(query);
      }
      // Un solo chequeo por fila: el texto precalculado cubre producto, códigos, series y lotes.
      if (columnId !== "descripcion") return false;
      return row.original.searchText.includes(query);
    },
    initialState: {
      sorting: [{ id: "diferencia", desc: true }],
      columnVisibility: { rubro: false, ...(isBranch ? { sucursal: false } : {}) },
    },
  });

  const filteredParents = table.getFilteredRowModel().rows.map((r) => r.original);
  const totals = { skus: filteredParents.length, unidades: 0, diferencia: 0, valorizado: 0 };
  for (const r of filteredParents) {
    totals.unidades += r.stockPlex;
    totals.diferencia += r.diferencia;
    totals.valorizado += r.subtotalPvp;
  }

  const handleExportExcel = useCallback(() => {
    const parents = table.getFilteredRowModel().rows.map((r) => r.original);
    if (parents.length === 0) {
      notify.info("Sin datos para exportar", "No hay productos visibles con los filtros actuales.");
      return;
    }

    const skusSheet = parents.map((r) => ({
      Sucursal: r.sucursal,
      "ID Producto": r.idProducto,
      Troquel: r.troquel,
      EAN: r.ean,
      Producto: r.descripcion,
      Laboratorio: r.laboratorio,
      Rubro: r.rubro,
      Stock: r.stockPlex,
      "Series habilitadas": r.seriesHabilitadas,
      Diferencia: r.diferencia,
      "Series inhabilitadas": r.seriesInhabilitadas,
      "Series pendientes": r.seriesPendientes,
      "Series dispensadas": r.seriesDispensadas,
      "Total histórico": r.totalHistorico,
      Costo: r.costo,
      PVP: r.pvp,
      "Subtotal costo": r.subtotalCosto,
      "Subtotal PVP": r.subtotalPvp,
    }));

    const seriesSheet: Array<Record<string, string | number>> = [];
    for (const p of parents) {
      for (const sub of p.subRows ?? []) {
        const s = sub.serie;
        if (!s) continue;
        seriesSheet.push({
          Sucursal: p.sucursal,
          "ID Producto": p.idProducto,
          EAN: p.ean,
          Producto: p.descripcion,
          Laboratorio: p.laboratorio,
          Serie: s.serie,
          Lote: s.lote,
          Vencimiento: formatDay(s.vencimiento),
          Estado: s.estado,
          GTIN: s.gtin,
          Proveedor: s.proveedor,
          "CUIT proveedor": s.cuitProveedor,
          Factura: s.factura,
          Remito: s.remito,
          Recepción: formatDay(s.fechaRecepcion),
        });
      }
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(skusSheet), "SKUs");
    XLSX.utils.book_append_sheet(
      wb,
      seriesSheet.length > 0
        ? XLSX.utils.json_to_sheet(seriesSheet)
        : XLSX.utils.aoa_to_sheet([["Sin series para los productos exportados"]]),
      "Series"
    );
    const today = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `Trazabilidad_${today}.xlsx`);
    notify.success(
      "Excel exportado",
      `Se exportaron ${parents.length.toLocaleString("es-AR")} productos y ${seriesSheet.length.toLocaleString("es-AR")} series.`
    );
  }, [table]);

  const busy = refreshing || syncing;
  const hasFilters = table.getState().columnFilters.length > 0 || Boolean(table.getState().globalFilter);

  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col gap-2 overflow-hidden px-4 py-5 md:px-6"
      style={
        {
          "--background": "var(--surface-3)",
          "--color-background": "var(--surface-3)",
        } as CSSProperties
      }
    >
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <DataTableTitle table={table}>Trazabilidad</DataTableTitle>
          {lastSyncedAt ? (
            <span className="text-xs text-muted-foreground tabular-nums">Sincronizado {formatSyncedAt(lastSyncedAt)}</span>
          ) : loadError ? (
            <span className="text-xs text-destructive" title={loadError}>
              Sin conexión a datos
            </span>
          ) : null}
          {sucursalesConError.length > 0 && (
            <Tooltip
              content={`Sin actualizar: ${sucursalesConError.map((s) => s.sucursal).join(", ")}`}
              side="bottom"
              hoverable={false}
            >
              <span
                tabIndex={0}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground outline-none focus-visible:text-foreground"
              >
                <HugeiconsIcon icon={Alert02Icon} size={13} strokeWidth={1.75} className="text-amber-500" />
                {sucursalesConError.length === 1
                  ? "1 sucursal sin actualizar"
                  : `${sucursalesConError.length} sucursales sin actualizar`}
              </span>
            </Tooltip>
          )}
        </div>
        <span className="ml-auto" />
        <TooltipGroup>
          <Button
            variant={soloDiferencias ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={soloDiferencias}
            onClick={() => setSoloDiferencias((v) => !v)}
            className={cn(soloDiferencias && "text-foreground")}
          >
            Solo con diferencias
          </Button>
          <Tooltip content="Exportar a Excel" side="bottom" hoverable={false}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Exportar a Excel"
              disabled={loading || rows.length === 0}
              onClick={handleExportExcel}
            >
              <HugeiconsIcon icon={Xls01Icon} size={15} strokeWidth={1.7} />
            </Button>
          </Tooltip>
          {canSync && (
            <Tooltip content="Sincronizar desde sucursales" side="bottom" hoverable={false}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Sincronizar desde sucursales"
                disabled={busy}
                onClick={() => void handleSync()}
              >
                <HugeiconsIcon
                  icon={DatabaseSync01Icon}
                  size={15}
                  strokeWidth={1.7}
                  className={cn(syncing && "animate-spin")}
                />
              </Button>
            </Tooltip>
          )}
          <Tooltip content="Refrescar" side="bottom" hoverable={false}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Refrescar"
              disabled={busy}
              onClick={() => void load(true)}
            >
              <RotateIcon size={15} className={cn(refreshing && "animate-spin")} />
            </Button>
          </Tooltip>
          <DataTableFilters table={table} />
          <DataTableViewOptions table={table} label="Columnas" />
          <DataTableSearch table={table} placeholder="Buscar producto, EAN, serie, lote..." />
        </TooltipGroup>
      </div>

      <DataTableFilterChips table={table} />

      {!loading && rows.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>
            <span className="text-foreground">{totals.skus.toLocaleString("es-AR")}</span> SKUs
          </span>
          <span>
            <span className="text-foreground">{formatNum(totals.unidades)}</span> unidades en stock
          </span>
          <span>
            Diferencia neta{" "}
            <span className={cn(totals.diferencia === 0 ? "text-foreground" : totals.diferencia > 0 ? "text-red-500" : "text-amber-500")}>
              {formatSigned(totals.diferencia)}
            </span>
          </span>
          <span>
            Valorizado <span className="text-foreground">{formatArs(totals.valorizado)}</span>
          </span>
        </div>
      )}

      <DataTable
        table={table}
        fill
        resizeColumns
        reorderColumns
        loading={loading}
        loadingRows={12}
        className={cn(
          "[&_tbody:has(>tr[data-expanded])>tr[data-depth='0']:not([data-expanded]):not([data-state='selected'])]:opacity-50",
          "[&_tbody>tr[data-depth='0']]:transition-opacity [&_tbody>tr[data-depth='0']]:duration-150",
          "[&_tbody:has(>tr[data-expanded])>tr[data-depth='0']:not([data-expanded]):hover]:opacity-100",
          "[&_tbody:has(>tr[data-expanded])>tr[data-depth='0']:not([data-expanded]):focus-within]:opacity-100",
          "[&_tr[data-expanded]_[data-subrow-guide]]:bg-foreground/25",
          "[&_tr[data-depth='1']_[data-subrow-guide]]:bg-foreground/25"
        )}
        empty={
          notReady
            ? {
                title: "La trazabilidad todavía no está disponible",
                description: canSync
                  ? "Sincronizá desde las sucursales para cargar los primeros datos."
                  : "Los datos aparecerán cuando se complete la primera sincronización.",
              }
            : rows.length === 0
              ? {
                  title: "Sin productos trazables",
                  description: canSync
                    ? "Sincronizá desde las sucursales para traer los datos actuales."
                    : "Todavía no hay datos sincronizados para mostrar.",
                }
              : soloDiferencias && data.length === 0
                ? { title: "No hay productos con diferencias", description: "El stock coincide con las series habilitadas." }
                : hasFilters
                  ? { title: "Sin coincidencias con los filtros actuales" }
                  : { title: "No se encontraron productos" }
        }
      />

      <DataTablePagination table={table} pageSizes={[10, 20, 50]} />
    </div>
  );
}
