"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
  DataTableSelectionBar,
  selectColumn,
  rowActionsColumn,
  useUndoableRows,
  type ColumnDef,
} from "@/components/ui/data-table";
import { MenuItem } from "@/components/ui/menu-item";
import { Tooltip, TooltipGroup } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDataTransferHorizontalIcon from "@hugeicons/core-free-icons/ArrowDataTransferHorizontalIcon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CheckIcon from "@hugeicons/core-free-icons/CheckIcon";
import Clock05Icon from "@hugeicons/core-free-icons/Clock05Icon";
import SearchCheckIcon from "@hugeicons/core-free-icons/SearchCheckIcon";
import Xls01Icon from "@hugeicons/core-free-icons/Xls01Icon";
import * as XLSX from "xlsx";
import { useIcons } from "@/lib/icon-context";
import { useShape } from "@/lib/shape-context";
import { typeClass, useSize } from "@/lib/size-context";
import { cn } from "@/lib/utils";
import { UndoToaster, showUndoToast } from "@/components/undo-toast";
import { InterfarmaciaPreviewModal } from "@/components/InterfarmaciaPreviewModal";
import { notify } from "@/lib/notifications";
import { useUser } from "@/contexts/UserContext";
import {
  fetchInterfarmaciasMesActual,
  markInterfarmaciasAudited,
  type EstadoInterfarmacia,
  type InterfarmaciaRow,
} from "@/services/interfarmaciasService";
import type { Row } from "@tanstack/react-table";

export type { EstadoInterfarmacia, InterfarmaciaRow };

const ESTADO_COLOR: Record<EstadoInterfarmacia, "amber" | "green" | "red" | "blue" | "gray"> = {
  "Abierto": "red",
  "En tránsito": "amber",
  "Recibido": "green",
  "Con diferencia": "red",
  "Auditado": "blue",
  "Anulado": "gray",
};

const ESTADO_OPTIONS = Object.entries(ESTADO_COLOR).map(([value, color]) => ({ value, color }));

const MONTHS_ES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const DAYS_ES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

function splitDateTimeEs(iso: string): { dateLabel: string; timeLabel: string | null } {
  if (!iso) return { dateLabel: "", timeLabel: null };
  const [datePart, timePart] = iso.trim().split(/[T ]/);
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) return { dateLabel: iso, timeLabel: null };
  const day = DAYS_ES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const year = y === new Date().getUTCFullYear() ? "" : `, ${y}`;
  return {
    dateLabel: `${day} ${d} ${MONTHS_ES[m - 1]}${year}`,
    timeLabel: timePart ? timePart.slice(0, 5) : null,
  };
}

function formatDayEs(iso: string) {
  const { dateLabel, timeLabel } = splitDateTimeEs(iso);
  return timeLabel ? `${dateLabel} ${timeLabel}` : dateLabel;
}

function DateTimeCell({ value }: { value: string }) {
  const { dateLabel, timeLabel } = splitDateTimeEs(value);
  return (
    <span className="inline-flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
      <span>{dateLabel}</span>
      {timeLabel && <span className="text-muted-foreground">{timeLabel}</span>}
    </span>
  );
}

const ARS_FORMAT = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCostoPPP(value: number) {
  return ARS_FORMAT.format(value);
}

function formatInterfarmaciaContext(row: Row<InterfarmaciaRow>): string {
  const item = row.original;
  const diff =
    item.unidadesRecibidas !== null ? item.unidadesRecibidas - item.unidadesEnviadas : null;
  const diffText = diff !== null && diff !== 0 ? ` (Dif: ${diff > 0 ? `+${diff}` : diff} u.)` : "";

  if (row.depth > 0) {
    const parent = row.getParentRow()?.original;
    const lines = [
      `${item.sucursalOrigen} (${item.sucursalDestino})`,
      `EAN: ${item.nroEnvio}${item.idProducto ? ` | IDProducto: ${item.idProducto}` : ""}${item.costoPPP !== undefined ? ` | Costo PPP: ${formatCostoPPP(item.costoPPP)}` : ""}`,
      parent
        ? `Interfarmacia Envío ${parent.nroEnvio} (${parent.sucursalOrigen} → ${parent.sucursalDestino} · Envío: ${formatDayEs(parent.fechaEnvio)} · Recepción: ${parent.fechaRecepcion ? formatDayEs(parent.fechaRecepcion) : "Pendiente"})`
        : null,
      `Estado: ${item.estado} | Enviadas: ${item.unidadesEnviadas} · Recibidas: ${item.unidadesRecibidas ?? "Pendiente"}${diffText}`,
      item.observacion ? `Obs: ${item.observacion}` : null,
    ];
    return lines.filter(Boolean).join("\n");
  }

  const lines = [
    `Interfarmacia Envío ${item.nroEnvio} (${formatDayEs(item.fechaEnvio)})`,
    `${item.sucursalOrigen} → ${item.sucursalDestino} | Recepción: ${item.fechaRecepcion ? formatDayEs(item.fechaRecepcion) : "Pendiente"}`,
    `Estado: ${item.estado} | ${item.totalSkus} SKUs · Enviadas: ${item.unidadesEnviadas} · Recibidas: ${item.unidadesRecibidas ?? "Pendiente"}${diffText}`,
    item.observacion ? `Obs: ${item.observacion}` : null,
  ];

  const diffSubs = (item.subRows ?? []).filter(
    (s) => s.unidadesRecibidas !== null && s.unidadesRecibidas !== s.unidadesEnviadas
  );
  if (diffSubs.length > 0) {
    lines.push("Detalle con diferencia:");
    for (const s of diffSubs) {
      const sDiff = (s.unidadesRecibidas ?? 0) - s.unidadesEnviadas;
      lines.push(
        `• ${s.sucursalOrigen} (EAN ${s.nroEnvio}): ${s.unidadesEnviadas} env. / ${s.unidadesRecibidas} rec. (${sDiff > 0 ? `+${sDiff}` : sDiff} u.)`
      );
    }
  }

  return lines.filter(Boolean).join("\n");
}

function sendContextToChat(text: string, targetBranch?: string) {
  navigator.clipboard?.writeText(text).catch(() => {});
  window.dispatchEvent(new CustomEvent("miplus:open-chat-context", { detail: { text, targetBranch } }));
}

function copyContextToClipboard(text: string) {
  navigator.clipboard?.writeText(text);
  notify.success("Contexto copiado", "Listo para pegar en el chat interno.");
}

const CHIP_RADIUS = { pill: "rounded-full", rounded: "rounded-md", sharp: "rounded-[1px]" };

/** Hugeicons ShippingTruck01 / DeliveryTruck01 / SearchTruck / ErrorTruck en estilo duotone real (relleno cerrado + ruedas huecas). */
function DuotoneTruckIcon({
  variant,
  className,
}: {
  variant: "shipping" | "delivery" | "search" | "error";
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={15}
      height={15}
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      {/* Relleno duotone cerrado de caja y cabina */}
      <path
        d="M2 7C2 5.58579 2 4.87868 2.43934 4.43934C2.87868 4 3.58579 4 5 4H12C13.4142 4 14.1213 4 14.5607 4.43934C15 4.87868 15 5.58579 15 7V17.5H4.5C3.56538 17.5 3.09808 17.5 2.75 17.299C2.52197 17.1674 2.33261 16.978 2.20096 16.75C2 16.4019 2 15.9346 2 15V7Z"
        fill="currentColor"
        fillOpacity={0.22}
      />
      <path
        d="M15 6.5H15.5C19.0899 6.5 22 9.41015 22 13V15.7632C22 15.9831 22 16.0931 21.9885 16.1855C21.9036 16.8669 21.3669 17.4036 20.6855 17.4885C20.5931 17.5 20.4831 17.5 20.2632 17.5H15V6.5Z"
        fill="currentColor"
        fillOpacity={0.22}
      />
      {/* Trazos originales Hugeicons */}
      {variant === "delivery" ? (
        <>
          <path
            d="M14.5 17.5H9.5M19.5 17.5H20.2632C20.4831 17.5 20.5931 17.5 20.6855 17.4885C21.3669 17.4036 21.9036 16.8669 21.9885 16.1855C22 16.0931 22 15.9831 22 15.7632V13C22 9.41015 19.0899 6.5 15.5 6.5M2 4H12C13.4142 4 14.1213 4 14.5607 4.43934C15 4.87868 15 5.58579 15 7V15.5M2 12.75V15C2 15.9346 2 16.4019 2.20096 16.75C2.33261 16.978 2.52197 17.1674 2.75 17.299C3.09808 17.5 3.56538 17.5 4.5 17.5"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M2 7H8M2 10H6"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <path
          d="M14.5 17.5H9.5M19.5 17.5H20.2632C20.4831 17.5 20.5931 17.5 20.6855 17.4885C21.3669 17.4036 21.9036 16.8669 21.9885 16.1855C22 16.0931 22 15.9831 22 15.7632V13C22 9.41015 19.0899 6.5 15.5 6.5M15 15.5V7C15 5.58579 15 4.87868 14.5607 4.43934C14.1213 4 13.4142 4 12 4H5C3.58579 4 2.87868 4 2.43934 4.43934C2 4.87868 2 5.58579 2 7V15C2 15.9346 2 16.4019 2.20096 16.75C2.33261 16.978 2.52197 17.1674 2.75 17.299C3.09808 17.5 3.56538 17.5 4.5 17.5"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {/* Lupa de auditoría (SearchTruck) */}
      {variant === "search" && (
        <>
          <circle cx={8} cy={9.75} r={2.35} fill="var(--background)" stroke="currentColor" strokeWidth={1.6} />
          <path d="M9.8 11.55L11.5 13.25" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
        </>
      )}
      {/* Cruz de diferencia (Cancel01 / Cross Hugeicons) */}
      {variant === "error" && (
        <path
          d="M6.6 8.6L10.4 12.4M10.4 8.6L6.6 12.4"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {/* Ruedas huecas (recortan el relleno de la carrocería limpiamente) */}
      <circle cx={17} cy={17.5} r={2.5} fill="var(--background)" stroke="currentColor" strokeWidth={1.75} />
      <circle cx={7} cy={17.5} r={2.5} fill="var(--background)" stroke="currentColor" strokeWidth={1.75} />
    </svg>
  );
}

function TagChips({ tags }: { tags: string[] }) {
  const shape = useShape();
  const compact = useSize().variant === "compact";
  return (
    <span className="flex h-[1lh] min-w-0 items-center gap-1 overflow-x-clip [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]">
      {tags.map((tag) => (
        <span
          key={tag}
          className={cn(
            "inline-flex shrink-0 items-center bg-hover px-2 text-foreground",
            CHIP_RADIUS[shape.variant],
            compact ? "h-5" : "h-6",
            typeClass("caption", compact ? "compact" : "default")
          )}
        >
          {tag}
        </span>
      ))}
    </span>
  );
}

function removeRows(list: InterfarmaciaRow[], ids: readonly string[]): InterfarmaciaRow[] {
  return list
    .filter((r) => !ids.includes(r.id))
    .map((r) => (r.subRows ? { ...r, subRows: removeRows(r.subRows, ids) } : r));
}

export default function Interfarmacias() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const history = useUndoableRows<InterfarmaciaRow>([], { getId: (r) => r.id });
  const rows = history.rows;
  const { apply, undoTo, stepCount } = history;
  const stepCountRef = useRef(stepCount);
  useEffect(() => {
    stepCountRef.current = stepCount;
  });

  const loadFromSupabase = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      const res = await fetchInterfarmaciasMesActual();
      if (!res.error) {
        startTransition(() => {
          apply("Sincronización de envíos", () => res.rows);
          setLastSyncedAt(res.lastSyncedAt);
          setLoadError(null);
        });
        void queryClient.invalidateQueries({ queryKey: ["interfarmacias-status-summary"] });
        if (manual) {
          if (res.rows.length > 0) {
            notify.success(
              "Interfarmacias actualizados",
              `Se actualizaron ${res.rows.length.toLocaleString("es-AR")} envíos.`
            );
          } else {
            notify.info("Sin envíos", "No hay envíos registrados para el período actual.");
          }
        }
      } else {
        startTransition(() => {
          setLoadError("No se pudieron actualizar los envíos.");
        });
        if (manual) {
          notify.error(
            "Error al actualizar",
            "No se pudieron cargar los envíos. Intentá nuevamente."
          );
        }
      }
      setRefreshing(false);
      startTransition(() => setLoading(false));
    },
    [apply, queryClient]
  );

  useEffect(() => {
    void loadFromSupabase(false);
  }, [loadFromSupabase]);

  const deleteRows = useCallback(
    (ids: string[], label: string) => {
      const before = stepCountRef.current;
      apply(label, (old) => removeRows(old, ids));
      showUndoToast(label, () => undoTo(before));
    },
    [apply, undoTo]
  );

  const markAudited = useCallback(
    (ids: string[], label: string) => {
      const before = stepCountRef.current;
      apply(label, (old) =>
        old.map((r) =>
          ids.includes(r.id)
            ? {
                ...r,
                estado: "Auditado" as const,
                tags: Array.from(new Set([...r.tags.filter((t) => t !== "Revisar"), "Auditado"])),
              }
            : r
        )
      );
      void markInterfarmaciasAudited(ids, user?.id).then(() => {
        void queryClient.invalidateQueries({ queryKey: ["interfarmacias-status-summary"] });
      });
      showUndoToast(label, () => undoTo(before));
    },
    [apply, queryClient, undoTo, user?.id]
  );

  const icons = useIcons();
  const RotateIcon = icons["rotate-ccw"];
  const sharp = useShape().variant === "sharp";
  const [skuCodeMode, setSkuCodeMode] = useState<"ean" | "idProducto">("ean");
  const [skuPriceMode, setSkuPriceMode] = useState<"costoPPP" | "precioPvp">("costoPPP");
  const [previewShipment, setPreviewShipment] = useState<InterfarmaciaRow | null>(null);

  const columns = useMemo<ColumnDef<InterfarmaciaRow>[]>(
    () => [
      selectColumn<InterfarmaciaRow>(),
      {
        accessorKey: "sucursalOrigen",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Origen (Envía)" />,
        enableHiding: false,
        meta: { label: "Origen (Envía)", lines: 1, className: "min-w-44" },
      },
      {
        accessorKey: "nroEnvio",
        header: ({ column }) => <DataTableColumnHeader column={column} title="N° Envío" />,
        cell: ({ row }) =>
          row.depth > 0 ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span className="tabular-nums text-muted-foreground">
                {skuCodeMode === "ean" ? row.original.nroEnvio : row.original.idProducto ?? row.original.nroEnvio}
              </span>
              <Tooltip
                content={skuCodeMode === "ean" ? "Cambiar a IDProducto" : "Cambiar a EAN"}
                side="top"
                hoverable={false}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={skuCodeMode === "ean" ? "Cambiar a IDProducto" : "Cambiar a EAN"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSkuCodeMode((prev) => (prev === "ean" ? "idProducto" : "ean"));
                  }}
                  className={cn(
                    "relative z-[1] flex size-6 shrink-0 items-center justify-center text-muted-foreground outline-none",
                    "transition-colors duration-80 hover:bg-hover hover:text-foreground",
                    sharp ? "rounded-[1px]" : "rounded-[4px]"
                  )}
                >
                  <HugeiconsIcon icon={ArrowDataTransferHorizontalIcon} size={14} strokeWidth={1.5} />
                </button>
              </Tooltip>
            </span>
          ) : (
            <span className="tabular-nums">{row.original.nroEnvio}</span>
          ),
        meta: { label: "N° Envío", lines: 1, className: "tabular-nums min-w-44" },
      },
      {
        accessorKey: "fechaEnvio",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Fecha envío" />,
        cell: ({ row }) => {
          if (row.depth <= 0) {
            return <DateTimeCell value={row.original.fechaEnvio} />;
          }
          const rawVal =
            skuPriceMode === "precioPvp" ? row.original.precioPvp : row.original.costoPPP;
          const label = skuPriceMode === "precioPvp" ? "Precio PVP" : "Costo PPP";
          return (
            <span className="inline-flex items-center gap-1.5 tabular-nums text-muted-foreground">
              <span title={label}>{rawVal !== undefined ? formatCostoPPP(rawVal) : "—"}</span>
              <Tooltip
                content={skuPriceMode === "costoPPP" ? "Mostrar Precio PVP" : "Mostrar Costo PPP"}
                side="top"
                hoverable={false}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={skuPriceMode === "costoPPP" ? "Cambiar a Precio PVP" : "Cambiar a Costo PPP"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSkuPriceMode((prev) => (prev === "costoPPP" ? "precioPvp" : "costoPPP"));
                  }}
                  className={cn(
                    "relative z-[1] flex size-6 shrink-0 items-center justify-center text-muted-foreground outline-none",
                    "transition-colors duration-80 hover:bg-hover hover:text-foreground",
                    sharp ? "rounded-[1px]" : "rounded-[4px]"
                  )}
                >
                  <HugeiconsIcon icon={ArrowDataTransferHorizontalIcon} size={14} strokeWidth={1.5} />
                </button>
              </Tooltip>
            </span>
          );
        },
        meta: { label: "Fecha envío", className: "min-w-40 tabular-nums whitespace-nowrap" },
      },
      {
        accessorKey: "fechaRecepcion",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Fecha recepción" />,
        cell: ({ row }) =>
          row.depth > 0 ? (
            <span>{row.original.fechaRecepcion}</span>
          ) : row.original.fechaRecepcion ? (
            <DateTimeCell value={row.original.fechaRecepcion} />
          ) : (
            <span className="text-muted-foreground">Pendiente</span>
          ),
        meta: { label: "Fecha recepción", lines: 1, className: "min-w-36" },
      },
      {
        accessorKey: "sucursalDestino",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Destino (Recibe)" />,
        meta: { label: "Destino (Recibe)", lines: 1, className: "min-w-36" },
      },
      {
        accessorKey: "estado",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Estado" />,
        cell: ({ row }) => {
          const estado = row.original.estado;
          if (estado === "Abierto") {
  return (
              <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-foreground">
                {row.depth > 0 ? (
                  <HugeiconsIcon
                    icon={Clock05Icon}
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-[oklch(0.55_0.16_300)] dark:text-[oklch(0.72_0.16_300)]"
                  />
                ) : (
                  <DuotoneTruckIcon
                    variant="error"
                    className="text-[oklch(0.55_0.16_300)] dark:text-[oklch(0.72_0.16_300)]"
                  />
                )}
                <span className="truncate">{estado}</span>
              </span>
            );
          }
          if (estado === "En tránsito") {
  return (
              <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-foreground">
                {row.depth > 0 ? (
                  <HugeiconsIcon
                    icon={Clock05Icon}
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-[oklch(0.58_0.135_62)] dark:text-[oklch(0.73_0.135_62)]"
                  />
                ) : (
                  <DuotoneTruckIcon
                    variant="delivery"
                    className="text-[oklch(0.58_0.135_62)] dark:text-[oklch(0.73_0.135_62)]"
                  />
                )}
                <span className="truncate">{estado}</span>
              </span>
            );
          }
          if (estado === "Recibido") {
  return (
              <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-foreground">
                {row.depth > 0 ? (
                  <HugeiconsIcon
                    icon={CheckIcon}
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-[oklch(0.56_0.125_132.616)] dark:text-[oklch(0.68_0.125_132.616)]"
                  />
                ) : (
                  <DuotoneTruckIcon
                    variant="shipping"
                    className="text-[oklch(0.56_0.125_132.616)] dark:text-[oklch(0.68_0.125_132.616)]"
                  />
                )}
                <span className="truncate">{estado}</span>
              </span>
            );
          }
          if (estado === "Auditado") {
  return (
              <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-foreground">
                {row.depth > 0 ? (
                  <HugeiconsIcon
                    icon={SearchCheckIcon}
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-[oklch(0.55_0.13_248)] dark:text-[oklch(0.72_0.13_248)]"
                  />
                ) : (
                  <DuotoneTruckIcon
                    variant="search"
                    className="text-[oklch(0.55_0.13_248)] dark:text-[oklch(0.72_0.13_248)]"
                  />
                )}
                <span className="truncate">{estado}</span>
              </span>
            );
          }
          if (estado === "Anulado") {
  return (
              <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-muted-foreground">
                {row.depth > 0 ? (
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                ) : (
                  <DuotoneTruckIcon variant="error" className="text-muted-foreground" />
                )}
                <span className="truncate">{estado}</span>
              </span>
            );
          }
  return (
            <span className="inline-flex h-[1lh] min-w-0 items-center gap-1.5 text-foreground">
              {row.depth > 0 ? (
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  size={15}
                  strokeWidth={1.75}
                  className="shrink-0 text-[oklch(0.55_0.155_24)] dark:text-[oklch(0.68_0.155_24)]"
                />
              ) : (
                <DuotoneTruckIcon
                  variant="error"
                  className="text-[oklch(0.55_0.155_24)] dark:text-[oklch(0.68_0.155_24)]"
                />
              )}
              <span className="truncate">{estado}</span>
            </span>
          );
        },
        meta: {
          label: "Estado",
          filter: { type: "options", options: ESTADO_OPTIONS },
        },
      },
      {
        accessorKey: "totalSkus",
        header: ({ column }) => <DataTableColumnHeader column={column} title="SKUs" />,
        cell: ({ row }) =>
          row.depth > 0 ? <span className="text-muted-foreground">—</span> : row.original.totalSkus,
        meta: { label: "SKUs", className: "tabular-nums" },
      },
      {
        accessorKey: "unidadesEnviadas",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Enviadas" />,
        meta: { label: "Enviadas", className: "tabular-nums" },
      },
      {
        accessorKey: "unidadesRecibidas",
        header: ({ column }) => <DataTableColumnHeader column={column} title="Recibidas" />,
        cell: ({ row }) =>
          row.original.unidadesRecibidas === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span
              className={cn(
                "tabular-nums",
                row.original.unidadesRecibidas !== row.original.unidadesEnviadas && "font-medium text-red-500"
              )}
            >
              {row.original.unidadesRecibidas}
            </span>
          ),
        meta: { label: "Recibidas", className: "tabular-nums" },
      },
      {
        accessorKey: "observacion",
        header: "Observación",
        meta: { label: "Observación", className: "w-full min-w-60", lines: 1 },
      },
      {
        accessorKey: "usuarioEnvio",
        header: "Operador envío",
        meta: { label: "Operador envío", lines: 1 },
      },
      {
        accessorKey: "usuarioRecepcion",
        header: "Operador recepción",
        cell: ({ row }) =>
          row.original.usuarioRecepcion ? (
            row.original.usuarioRecepcion
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        meta: { label: "Operador recepción", lines: 1 },
      },
      {
        accessorKey: "tags",
        header: "Etiquetas",
        enableSorting: false,
        cell: ({ row }) => <TagChips tags={row.original.tags} />,
        meta: { label: "Etiquetas", className: "min-w-48" },
      },
      rowActionsColumn<InterfarmaciaRow>((row) => {
        const parentShipment =
          row.depth > 0 ? row.getParentRow()?.original ?? row.original : row.original;
        const targetBranch = parentShipment.sucursalOrigen;
        const copyValue =
          row.depth > 0 && skuCodeMode === "idProducto"
            ? row.original.idProducto ?? row.original.nroEnvio
            : row.original.nroEnvio;
        const copyLabel =
          row.depth > 0 ? (skuCodeMode === "idProducto" ? "Copiar IDProducto" : "Copiar EAN") : "Copiar N° Envío";
  return (
          <>
            <MenuItem
              index={0}
              label="Previsualizar documento"
              onSelect={() => setPreviewShipment(parentShipment)}
            />
            <MenuItem
              index={1}
              label={targetBranch ? `Enviar a ${targetBranch}` : "Enviar al chat"}
              onSelect={() => sendContextToChat(formatInterfarmaciaContext(row), targetBranch)}
            />
            <MenuItem
              index={2}
              label="Copiar contexto"
              onSelect={() => copyContextToClipboard(formatInterfarmaciaContext(row))}
            />
            <MenuItem
              index={3}
              label={copyLabel}
              onSelect={() => navigator.clipboard?.writeText(copyValue)}
            />
            <MenuItem
              index={4}
              label="Marcar como auditado"
              onSelect={() => markAudited([row.original.id], `Auditado envío ${row.original.nroEnvio}`)}
            />
            <MenuItem
              index={5}
              label="Quitar de la vista"
              destructive
              onSelect={() => deleteRows([row.original.id], `Eliminado envío ${row.original.nroEnvio}`)}
            />
          </>
        );
      }),
    ],
    [deleteRows, markAudited, sharp, skuCodeMode, skuPriceMode]
  );

  const table = useDataTable({
    data: rows,
    columns,
    pageSize: 20,
    getRowId: (row) => row.id,
    getSubRows: (row) => row.subRows,
    filterFromLeafRows: false,
    maxLeafRowFilterDepth: 0,
    globalFilterFn: (row, columnId, search) => {
      const query = (typeof search === "string" ? search : search?.query ?? "").trim().toLowerCase();
      if (!query) return true;
      if (typeof search === "object" && search?.column && search.column !== columnId) return false;
      const value = row.getValue(columnId);
      const text = Array.isArray(value) ? value.join(" ") : String(value ?? "");
      if (text.toLowerCase().includes(query)) return true;
      const subs = row.original.subRows;
      if (!subs?.length) return false;
      return subs.some((sub) => {
        const subVal = sub[columnId as keyof InterfarmaciaRow];
        const subText = Array.isArray(subVal) ? subVal.join(" ") : String(subVal ?? "");
        if (subText.toLowerCase().includes(query)) return true;
        return columnId === "nroEnvio" && !!sub.idProducto?.toLowerCase().includes(query);
      });
    },
    initialState: {
      sorting: [{ id: "fechaEnvio", desc: true }],
      columnVisibility: { tags: false, usuarioEnvio: false, usuarioRecepcion: false },
    },
  });

  const handleExportExcel = useCallback(() => {
    const filteredParents = table
      .getFilteredRowModel()
      .rows.map((r) => r.original)
      .filter((r) => !r.isSubRow);

    if (filteredParents.length === 0) {
      notify.info("Sin datos para exportar", "No hay envíos visibles con los filtros actuales.");
      return;
    }

    const enviosSheet = filteredParents.map((r) => ({
      "N° Envío": r.nroEnvio,
      "Origen": r.sucursalOrigen,
      "Destino": r.sucursalDestino,
      "Fecha Envío": r.fechaEnvio,
      "Fecha Recepción": r.fechaRecepcion || "",
      "Estado": r.estado,
      "SKUs": r.totalSkus,
      "Unidades Enviadas": r.unidadesEnviadas,
      "Unidades Recibidas": r.unidadesRecibidas ?? "",
      "Diferencia":
        r.unidadesRecibidas !== null ? r.unidadesRecibidas - r.unidadesEnviadas : "",
      "Operador Envío": r.usuarioEnvio || "",
      "Operador Recepción": r.usuarioRecepcion || "",
      "Observación": r.observacion || "",
    }));

    const detalleSheet: Array<Record<string, string | number>> = [];
    for (const parent of filteredParents) {
      for (const sub of parent.subRows ?? []) {
        detalleSheet.push({
          "N° Envío": parent.nroEnvio,
          "Origen": parent.sucursalOrigen,
          "Destino": parent.sucursalDestino,
          "Fecha Envío": parent.fechaEnvio,
          "Estado Envío": parent.estado,
          "EAN": sub.nroEnvio,
          "ID Producto": sub.idProducto || "",
          "Producto": sub.sucursalOrigen,
          "Laboratorio": sub.sucursalDestino,
          "Rubro": sub.fechaRecepcion || "",
          "Enviadas": sub.unidadesEnviadas,
          "Recibidas": sub.unidadesRecibidas ?? "",
          "Diferencia":
            sub.unidadesRecibidas !== null ? sub.unidadesRecibidas - sub.unidadesEnviadas : "",
          "Costo PPP": sub.costoPPP ?? 0,
          "Observación": sub.observacion || "",
        });
      }
    }

    const wb = XLSX.utils.book_new();
    const wsEnvios = XLSX.utils.json_to_sheet(enviosSheet);
    XLSX.utils.book_append_sheet(wb, wsEnvios, "Envíos");

    if (detalleSheet.length > 0) {
      const wsDetalle = XLSX.utils.json_to_sheet(detalleSheet);
      XLSX.utils.book_append_sheet(wb, wsDetalle, "Detalle SKUs");
    }

    const today = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `Interfarmacias_${today}.xlsx`);
    notify.success(
      "Excel exportado",
      `Se exportaron ${filteredParents.length.toLocaleString("es-AR")} envíos.`
    );
  }, [table]);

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
        <div className="flex items-baseline gap-2.5">
          <DataTableTitle table={table}>Interfarmacias</DataTableTitle>
          {lastSyncedAt ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              Sincronizado{" "}
              {new Date(lastSyncedAt).toLocaleDateString("es-AR", {
                day: "2-digit",
                month: "2-digit",
                year: "numeric",
              })}{" "}
              ·{" "}
              {new Date(lastSyncedAt).toLocaleTimeString("es-AR", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })}
            </span>
          ) : loadError ? (
            <span className="text-xs text-destructive" title={loadError}>
              Sin conexión a datos
            </span>
          ) : null}
        </div>
        <span className="ml-auto" />
        <TooltipGroup>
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
          <Tooltip content="Refrescar envíos" side="bottom" hoverable={false}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Refrescar envíos"
              disabled={refreshing}
              onClick={() => void loadFromSupabase(true)}
            >
              <RotateIcon size={15} className={cn(refreshing && "animate-spin")} />
            </Button>
          </Tooltip>
          <DataTableFilters table={table} />
          <DataTableViewOptions table={table} label="Columnas" />
          <DataTableSearch table={table} placeholder="Buscar N° envío, sucursal, EAN..." />
        </TooltipGroup>
      </div>

      <DataTableFilterChips table={table} />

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
          rows.length === 0
            ? {
                title: "No quedan interfarmacias en la vista",
                description: "Podés deshacer la última acción para recuperarlas.",
                action: history.canUndo ? (
                  <Button variant="ghost" size="sm" onClick={history.undo}>
                    Deshacer
                  </Button>
                ) : undefined,
              }
            : table.getState().columnFilters.length > 0
              ? { title: "Sin coincidencias con los filtros actuales" }
              : {
                  title: "No se encontraron interfarmacias",
                  description: "Probá buscar por N° de envío, sucursal o EAN.",
                }
        }
        onUndo={history.undo}
        onRedo={history.redo}
      />

      <DataTablePagination table={table} pageSizes={[10, 20, 50]} />

      <DataTableSelectionBar
        table={table}
        actions={(picked) => {
          const branches = Array.from(
            new Set(
              picked
                .map((r) => (r.depth > 0 ? r.getParentRow()?.original.sucursalOrigen : r.original.sucursalOrigen))
                .filter(Boolean)
            )
          );
          const singleBranch = branches.length === 1 ? branches[0] : undefined;
          return [
          {
            value: "send-chat",
            label: singleBranch ? `Enviar a ${singleBranch}` : "Enviar al chat",
            icon: icons["message-circle"],
            onSelect: () => {
              sendContextToChat(picked.map((r) => formatInterfarmaciaContext(r)).join("\n\n"), singleBranch);
              table.resetRowSelection();
            },
          },
          {
            value: "copy-context",
            label: picked.length === 1 ? "Copiar contexto" : `Copiar ${picked.length} contextos`,
            icon: icons.copy,
            onSelect: () => {
              copyContextToClipboard(picked.map((r) => formatInterfarmaciaContext(r)).join("\n\n"));
              table.resetRowSelection();
            },
          },
          {
            value: "audit",
            label: picked.length === 1 ? "Marcar auditado" : `Auditar ${picked.length} envíos`,
            icon: icons.check,
            onSelect: () => {
              markAudited(
                picked.map((r) => r.original.id),
                picked.length === 1
                  ? `Auditado envío ${picked[0].original.nroEnvio}`
                  : `Auditados ${picked.length} interfarmacias`
              );
              table.resetRowSelection();
            },
          },
          {
            value: "copy",
            label: "Copiar N° Envío",
            icon: icons.copy,
            onSelect: () => navigator.clipboard?.writeText(picked.map((r) => r.original.nroEnvio).join("\n")),
          },
          {
            value: "delete",
            label: picked.length === 1 ? "Quitar" : `Quitar ${picked.length} filas`,
            icon: icons.x,
            destructive: true,
            onSelect: () => {
              deleteRows(
                picked.map((r) => r.original.id),
                picked.length === 1
                  ? `Eliminado envío ${picked[0].original.nroEnvio}`
                  : `Eliminados ${picked.length} interfarmacias`
              );
              table.resetRowSelection();
            },
          },
        ];
        }}
      />

      <InterfarmaciaPreviewModal
        shipment={previewShipment}
        onClose={() => setPreviewShipment(null)}
      />

      <UndoToaster />
    </div>
  );
}
