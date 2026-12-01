import { useMemo, useState } from "react";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FunnelChart, type FunnelStage } from "@/components/charts/funnel-chart";
import { WidgetSkeleton } from "../WidgetSkeleton";
import { useDashboardMetrics } from "@/hooks/useDashboardMetrics";

interface RubroStage extends FunnelStage {
  controlled: number;
  total: number;
  percentage: number;
}

const RUBROS_ORDER = ["Medicamentos", "Perfumería", "Accesorios", "Varios"] as const;

export function LabProgressFunnelWidget() {
  const { activeInventories, globalProgress, isLoading } = useDashboardMetrics();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const data = useMemo<RubroStage[]>(() => {
    const cats: Record<(typeof RUBROS_ORDER)[number], { total: number; controlled: number }> = {
      Medicamentos: { total: 0, controlled: 0 },
      Perfumería: { total: 0, controlled: 0 },
      Accesorios: { total: 0, controlled: 0 },
      Varios: { total: 0, controlled: 0 },
    };

    for (const inv of activeInventories as any[]) {
      if (inv.isDischarged) continue;
      const labName = (inv.labName || inv.laboratory || "").toUpperCase();
      const catNorm = (inv.category || "VARIOS")
        .toUpperCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      if (labName === "_CONFIG_" || catNorm === "SYSTEM") continue;

      let key: (typeof RUBROS_ORDER)[number] = "Varios";
      if (catNorm === "MEDICAMENTOS") key = "Medicamentos";
      else if (catNorm === "PERFUMERIA") key = "Perfumería";
      else if (catNorm === "ACCESORIOS") key = "Accesorios";

      cats[key].total += 1;
      if (inv.status === "controlado" || inv.status === "por_controlar") {
        cats[key].controlled += 1;
      }
    }

    return RUBROS_ORDER.map((label) => {
      const { total, controlled } = cats[label];
      const percentage = total > 0 ? Math.round((controlled / total) * 100) : 0;
      return {
        label,
        value: total,
        displayValue: `${controlled}/${total}`,
        controlled,
        total,
        percentage,
      };
    }).sort((a, b) => b.total - a.total);
  }, [activeInventories]);

  const totals = useMemo(
    () =>
      data.reduce(
        (acc, r) => ({
          total: acc.total + r.total,
          controlled: acc.controlled + r.controlled,
        }),
        { total: 0, controlled: 0 }
      ),
    [data]
  );

  const activeRubro = hoveredIndex !== null ? data[hoveredIndex] : null;
  const headerPct = activeRubro ? activeRubro.percentage : globalProgress;
  const headerSubtitle = activeRubro
    ? `Avance en ${activeRubro.label} (${activeRubro.controlled} de ${activeRubro.total})`
    : `Avance total acumulado (${totals.controlled} de ${totals.total} laboratorios)`;

  if (isLoading) {
    return <WidgetSkeleton variant="progress" />;
  }

  return (
    <div className="h-full flex flex-col">
      <CardHeader className="pb-0 pt-4 px-5 flex flex-row items-center justify-between space-y-0 text-foreground">
        <div className="flex flex-col gap-0.5">
          <CardTitle className="text-lg font-medium tracking-tight">
            Avance de Laboratorios
          </CardTitle>
          <p className="text-xs text-muted-foreground tabular-nums">
            {headerSubtitle}
          </p>
        </div>
        <span className="text-2xl font-bold tracking-tight tabular-nums text-foreground">
          {headerPct}%
        </span>
      </CardHeader>

      <CardContent className="flex-1 px-5 pt-3 pb-4 flex flex-col justify-center min-h-0">
        {totals.total === 0 ? (
          <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
            Sin laboratorios asignados en el ciclo activo.
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex items-center">
            <FunnelChart
              color="#2563EB"
              data={data}
              hoveredIndex={hoveredIndex}
              layers={3}
              onHoverChange={setHoveredIndex}
              className="w-full h-full"
            />
          </div>
        )}
      </CardContent>
    </div>
  );
}
