import React from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import BookOpen02Icon from "@hugeicons/core-free-icons/BookOpen02Icon";
import { cn } from "@/lib/utils";
import { useWindowManager } from "@/contexts/WindowManagerContext";
import { surfaceClasses } from "@/lib/surface-classes";
import { Button } from "@/components/ui/button";

interface TrainingCenterButtonProps {
    className?: string;
}

export function TrainingCenterButton({
    className
}: TrainingCenterButtonProps) {
    const { openWindow } = useWindowManager();

    const handleOpenForo = () => {
        openWindow("/foro", "Capacitación", undefined, false);
    };

    return (
        <Button
            variant="ghost"
            size="icon"
            onClick={handleOpenForo}
            className={cn(
                "h-[34px] w-[34px] rounded-lg shrink-0 cursor-pointer",
                surfaceClasses(3),
                className
            )}
            title="Centro de Capacitación"
        >
            <HugeiconsIcon icon={BookOpen02Icon} size={20} strokeWidth={1.75} className="size-5 text-current" />
        </Button>
    );
}
