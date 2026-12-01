import { memo } from "react";
import { InterfarmaciasPieWidget } from "@/components/dashboard/widgets/InterfarmaciasPieWidget";
import { UpcomingInventoriesWidget } from "@/components/dashboard/widgets/UpcomingInventoriesWidget";
import { CountdownWidget } from "@/components/dashboard/widgets/CountdownWidget";
import { LabProgressFunnelWidget } from "@/components/dashboard/widgets/LabProgressFunnelWidget";
import { TrendsChartWidget } from "@/components/dashboard/widgets/TrendsChartWidget";
import { BranchMonitorWidget } from "@/components/dashboard/widgets/BranchMonitorWidget";
import { WidgetSkeleton } from "@/components/dashboard/WidgetSkeleton";
import { hasPermission } from "@/config/permissions";
import { User } from "@/contexts/UserContext";

interface WidgetRendererProps {
    widgetType: string;
    user: User | null;
    metrics: any;
    globalProgress: number;
    assignedDays: number;
    cycleStartDate: string | null;
    onEditConfig: () => void;
    isLocked?: boolean;
    lockReason?: 'manual' | 'deadline' | null;
    onToggleLock?: (isLocked: boolean) => void;
    isLoading?: boolean;
}

export const WidgetRenderer = memo(({
    widgetType,
    user,
    metrics,
    globalProgress,
    assignedDays,
    cycleStartDate,
    onEditConfig,
    isLocked,
    lockReason,
    onToggleLock,
    isLoading
}: WidgetRendererProps) => {

    switch (widgetType) {
        case 'interfarmacias-pie':
            return <InterfarmaciasPieWidget />;
        case 'metrics-carousel':
            return <TrendsChartWidget type="positive" />;
        case 'upcoming-inventories':
            return <UpcomingInventoriesWidget />;
        case 'trends-chart':
            return <TrendsChartWidget type="negative" />;
        case 'countdown':
            if (isLoading) {
                return <WidgetSkeleton />;
            }
            return (
                <CountdownWidget
                    assignedDays={assignedDays}
                    startDate={cycleStartDate}
                    totalProgress={globalProgress}
                    isEditable={hasPermission(user, 'MANAGE_INVENTORY_CONFIG')}
                    onEdit={onEditConfig}
                    isLocked={isLocked}
                    lockReason={lockReason}
                    onToggleLock={onToggleLock}
                    canManageLock={user?.role === 'admin' || user?.role === 'mod'}
                />
            );
        case 'lab-progress':
            return <LabProgressFunnelWidget />;
        case 'branch-monitor':
            return (
                <BranchMonitorWidget
                    assignedDays={assignedDays}
                    cycleStartDate={cycleStartDate}
                />
            );
        default:
            return null;
    }
});
