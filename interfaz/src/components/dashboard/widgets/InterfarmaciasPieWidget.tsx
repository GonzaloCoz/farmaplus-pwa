import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CardTitle } from "@/components/ui/card";
import { PieChart } from "@/components/charts/pie-chart";
import { PieTicks } from "@/components/charts/pie-ticks";
import { PieCenter } from "@/components/charts/pie-center";
import {
  Legend,
  LegendItemComponent,
  LegendLabel,
  LegendMarker,
} from "@/components/charts/legend";
import type { PieData } from "@/components/charts/pie-context";
import { WidgetSkeleton } from "../WidgetSkeleton";
import { useUser } from "@/contexts/UserContext";
import {
  fetchInterfarmaciasStatusSummary,
  type EstadoInterfarmacia,
} from "@/services/interfarmaciasService";

const STATUS_KEYS: EstadoInterfarmacia[] = [
  "Recibido",
  "En tránsito",
  "Abierto",
  "Con diferencia",
  "Auditado",
  "Anulado",
];

// Paleta Ocean de Bklit UI (orden visual de mayor a menor)
const OCEAN_PALETTE = [
  "#2563EB", // Electric Blue
  "#00CFE8", // Bright Cyan
  "#2CE5B5", // Aqua Mint
  "#94A3FA", // Periwinkle
  "#C0EAFF", // Ice Sky
  "#38BDF8", // Sky Blue
];

export function InterfarmaciasPieWidget() {
  const { user } = useUser();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const branchName = user?.branchName || user?.branchSheet || "";

  const { data: summary, isLoading } = useQuery({
    queryKey: ["interfarmacias-status-summary", branchName],
    queryFn: () => fetchInterfarmaciasStatusSummary(branchName),
    staleTime: 1000 * 60 * 5,
    placeholderData: keepPreviousData,
  });

  const pieData = useMemo<PieData[]>(() => {
    if (!summary) return [];
    return STATUS_KEYS.map((key) => ({
      label: key,
      value: summary.counts[key] || 0,
    }))
      .filter((d) => d.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((d, idx) => ({
        ...d,
        color: OCEAN_PALETTE[idx % OCEAN_PALETTE.length],
      }));
  }, [summary]);

  const legendItems = useMemo(
    () =>
      pieData.map((d) => ({
        label: d.label,
        value: d.value,
        color: d.color || OCEAN_PALETTE[0],
      })),
    [pieData]
  );

  if (isLoading) {
    return <WidgetSkeleton variant="analyst" />;
  }

  return (
    <div className="relative h-full w-full flex items-center justify-between gap-2 px-5 py-3 overflow-hidden">
      <div className="flex flex-col justify-between h-full min-w-0 shrink-0 py-1">
        <CardTitle className="text-base font-medium tracking-tight text-foreground truncate">
          Interfarmacias
        </CardTitle>

        {legendItems.length > 0 && (
          <Legend
            hoveredIndex={hoveredIndex}
            items={legendItems}
            onHoverChange={setHoveredIndex}
            className="flex-col items-start gap-0.5 py-0"
          >
            <LegendItemComponent className="px-1.5 py-0.5 gap-1.5">
              <LegendMarker className="h-2 w-2" />
              <LegendLabel className="text-xs leading-tight" />
            </LegendItemComponent>
          </Legend>
        )}
      </div>

      <div className="flex-1 h-full flex items-center justify-center min-w-0">
        {pieData.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center">
            Sin envíos en el período.
          </p>
        ) : (
          <PieChart
            data={pieData}
            innerRadius={38}
            size={188}
            hoverOffset={16}
            padAngle={0.04}
            hoveredIndex={hoveredIndex}
            onHoverChange={setHoveredIndex}
          >
            <PieTicks hoverEffect="tick" sliceGap={0.11} />
            <PieCenter defaultLabel="Envíos" valueDisplay="value" />
          </PieChart>
        )}
      </div>
    </div>
  );
}
