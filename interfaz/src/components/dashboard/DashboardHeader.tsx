import { motion } from "motion/react";
import { useUser } from "@/contexts/UserContext";
import { OnlinePresenceBar } from "./OnlinePresenceBar";

const itemVariants = {
    hidden: { opacity: 0, y: 20 },
    show: { opacity: 1, y: 0 }
};

export function DashboardHeader() {
    const { user } = useUser();

    const getGreeting = () => {
        const hour = new Date().getHours();
        if (hour >= 6 && hour < 12) return "Buenos días";
        if (hour >= 12 && hour < 20) return "Buenas tardes";
        return "Buenas noches";
    };

    const showBranchName = user?.branchName &&
        user.branchName !== 'Casa Central' &&
        user.role !== 'admin' &&
        user.role !== 'mod';

    return (
        <motion.div variants={itemVariants} className="space-y-1.5">
            {/* Date */}
            <div className="text-muted-foreground text-xs font-normal">
                {new Date().toLocaleDateString('es-AR', { weekday: 'long', month: 'long', day: '2-digit', year: 'numeric' })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="text-2xl font-medium tracking-tight text-foreground">
                    {getGreeting()}, {user?.name.split(' ')[0]}
                    {showBranchName && (
                        <span className="text-muted-foreground font-normal ml-2">
                            {user.branchName}
                        </span>
                    )}
                    <span className="wave ml-2 select-none" aria-hidden="true">👋</span>
                </h1>

                <OnlinePresenceBar />
            </div>
        </motion.div>
    );
}
