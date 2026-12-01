
import { useMemo, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useUser } from '@/contexts/UserContext';
import { cyclicInventoryService } from '@/services/cyclicInventoryService';
import { requestsService } from '@/services/requestsService';
import { getProductCount } from "@/services/preCountDB";
import { auditService } from "@/services/auditService";

export function useDashboardMetrics() {
    const { user } = useUser();
    const queryClient = useQueryClient();
    const branch = user?.branchSheet || user?.branchName;

    // 1. Fetch Inventories & Config using React Query
    const { data: rawInventories = [], isLoading: isLoadingInventories } = useQuery({
        queryKey: ['cyclic-inventories', branch],
        queryFn: async () => {
            if (!branch) return [];
            try {
                return await cyclicInventoryService.getAllCyclicInventories(branch);
            } catch (error) {
                console.error("Error loading inventories:", error);
                return [];
            }
        },
        enabled: !!branch,
        staleTime: 1000 * 60 * 5, // 5 minutes cache
        placeholderData: keepPreviousData,
    });

    // Fetch approved bajas for this branch
    const { data: approvedBajas = [] } = useQuery({
        queryKey: ['approved-bajas', branch],
        queryFn: async () => {
            if (!branch) return [];
            try {
                return await requestsService.getApprovedBajas(branch);
            } catch (err) {
                console.error("Error loading approved bajas in useDashboardMetrics:", err);
                return [];
            }
        },
        enabled: !!branch,
        staleTime: 1000 * 60 * 5,
        placeholderData: keepPreviousData,
    });

    const bajaMap = useMemo(() => {
        const map = new Map<string, Set<string> | true>();
        for (const b of approvedBajas) {
            const lab = (b.targetName || '').trim().toUpperCase();
            if (!b.category || b.category === "BAJA TOTAL" || b.category === "TODOS" || b.category === "GENERAL") {
                map.set(lab, true);
            } else {
                const cats = b.category.split(',').map(c => c.trim().toUpperCase());
                const existing = map.get(lab);
                if (existing !== true) {
                    if (existing instanceof Set) {
                        cats.forEach(c => existing.add(c));
                    } else {
                        map.set(lab, new Set(cats));
                    }
                }
            }
        }
        return map;
    }, [approvedBajas]);

    const checkIsDischarged = useCallback((labName: string, categoryName?: string) => {
        if (bajaMap.size === 0) return false;
        const normLab = (labName || '').trim().toUpperCase();
        const match = bajaMap.get(normLab);
        if (match === true) return true;
        if (match instanceof Set && categoryName) {
            return match.has(categoryName.trim().toUpperCase());
        }
        return false;
    }, [bajaMap]);

    const { data: config = {}, isLoading: isLoadingConfig, isPlaceholderData: isConfigPlaceholder } = useQuery({
        queryKey: ['branch-config', branch],
        queryFn: async () => {
            if (!branch) return {};
            try {
                return await cyclicInventoryService.getBranchConfig(branch);
            } catch (error) {
                console.error("Error loading config:", error);
                return {};
            }
        },
        enabled: !!branch,
        staleTime: 1000 * 60 * 30, // 30 minutes cache
        placeholderData: keepPreviousData,
    });

    const configDays = (config as any)?.days || 0;
    const configStartDate = (config as any)?.startDate || null;

    const { data: activeProductCount = 0 } = useQuery({
        queryKey: ['active-products-count'],
        queryFn: async () => {
            try {
                return await getProductCount();
            } catch (e) {
                return 0;
            }
        },
        staleTime: 1000 * 60 * 60 * 24, // 24 hours
        gcTime: 1000 * 60 * 60 * 24,
    });

    // Fetch lock status
    const { data: lockStatus = { isLocked: false, reason: null }, isLoading: isLoadingLock } = useQuery({
        queryKey: ['branch-lock-status', user?.branchName, configDays, configStartDate],
        queryFn: async () => {
            if (!user?.branchName) return { isLocked: false, reason: null };
            try {
                return await cyclicInventoryService.isInventoryLocked(user.branchName, configDays, configStartDate);
            } catch (error) {
                console.error('Error checking lock status:', error);
                return { isLocked: false, reason: null };
            }
        },
        enabled: !!user?.branchName && !isLoadingConfig && !isConfigPlaceholder,
        staleTime: 1000 * 60 * 5, // 5 minutes cache
        placeholderData: keepPreviousData,
    });

    const isLoading = isLoadingInventories || isLoadingConfig || isLoadingLock;

    // Mutation to update config (supports bulk)
    const updateConfigMutation = useMutation({
        mutationFn: async (variables: { branches: string[], days: number, startDate?: string }) => {
            // Use bulk service
            await cyclicInventoryService.saveBulkBranchConfig(variables.branches, variables.days, variables.startDate);

            // Audit Log for each branch (could be many, but keeping it simple for now)
            // Log only one entry for the bulk action to avoid spamming logs if many branches
            await auditService.logAction({
                action: 'CONFIG_UPDATE_BULK',
                entityType: 'BRANCH_CONFIG',
                branchId: variables.branches.join(', '),
                userId: user?.id,
                details: {
                    days: variables.days,
                    startDate: variables.startDate,
                    count: variables.branches.length
                }
            });
        },
        onSuccess: () => {
            // Invalidate all branch configurations and monitor summaries
            queryClient.invalidateQueries({ queryKey: ['branch-config'] });
            queryClient.invalidateQueries({ queryKey: ['branch-summaries-lite'] });
            queryClient.invalidateQueries({ queryKey: ['cyclic-inventories'] });
        }
    });

    const updateConfig = async (branches: string[], days: number, startDate?: string) => {
        if (!branches || branches.length === 0) return;
        await updateConfigMutation.mutateAsync({ branches, days, startDate });
    };

    // Mutation to toggle lock
    const toggleLockMutation = useMutation({
        mutationFn: async (variables: { branch: string, isLocked: boolean }) => {
            await cyclicInventoryService.toggleBranchLock(variables.branch, variables.isLocked);

            // Audit Log
            await auditService.logAction({
                action: variables.isLocked ? 'INVENTORY_LOCKED' : 'INVENTORY_UNLOCKED',
                entityType: 'BRANCH_INVENTORY',
                branchId: variables.branch,
                userId: user?.id,
                details: { isLocked: variables.isLocked }
            });
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['branch-lock-status', user?.branchName] });
        }
    });

  const toggleLock = async (isLocked: boolean) => {
        if (!user?.branchName) return;
        await toggleLockMutation.mutateAsync({ branch: user.branchName, isLocked });
    };

    // Map inventories with isDischarged flag based on approved bajas
    const inventories = useMemo(() => {
        return rawInventories.map((inv: any) => ({
            ...inv,
            isDischarged: checkIsDischarged(inv.labName, inv.category)
        }));
    }, [rawInventories, checkIsDischarged]);

    // Filter to active rounds only for computing current cycle metrics and progress (excluding discharged labs)
    const activeInventories = useMemo(() => {
        if (!inventories.length || !config) return [];
        
        const rounds = (config as any)?.rounds || {};
        const generalRound = rounds['GENERAL'] || 1;
        
        return inventories.filter((lab: any) => {
            if (lab.isDischarged) return false;
            const catNorm = (lab.category || 'VARIOS').toUpperCase();
            const activeRound = rounds[catNorm] || generalRound;
            return (lab.round || 1) === activeRound;
        });
    }, [inventories, config]);

    // 2. Metrics Calculation - Returning Object structure as expected by consumers
    const metrics = useMemo(() => {
        if (!activeInventories.length) {
            return {
                totalStock: 0,
                activeProducts: activeProductCount,
                negativeStock: 0,
                positiveStock: 0,
                negativeUnits: 0,
                positiveUnits: 0,
                totalSystemUnits: 0
            };
        }

        const aggregated = activeInventories.reduce((acc: any, inv: any) => ({
            negativeStock: acc.negativeStock + (inv.negativeValue || 0),
            positiveStock: acc.positiveStock + (inv.positiveValue || 0),
            totalStock: acc.totalStock + (inv.differenceValue || 0), // Assuming differenceValue is the net impact $
            negativeUnits: acc.negativeUnits + (inv.negativeUnits || 0),
            positiveUnits: acc.positiveUnits + (inv.positiveUnits || 0),
            totalSystemUnits: acc.totalSystemUnits + (inv.totalSystemUnits || 0)
        }), {
            negativeStock: 0,
            positiveStock: 0,
            totalStock: 0,
            negativeUnits: 0,
            positiveUnits: 0,
            totalSystemUnits: 0
        });

        return {
            totalStock: aggregated.totalStock,
            activeProducts: activeProductCount,
            negativeStock: aggregated.negativeStock,
            positiveStock: aggregated.positiveStock,
            negativeUnits: aggregated.negativeUnits,
            positiveUnits: aggregated.positiveUnits,
            totalSystemUnits: aggregated.totalSystemUnits
        };
    }, [activeInventories, activeProductCount]);

    const globalProgress = useMemo(() => {
        // Include all laboratories regardless of item count to match the new Coverage logic
        if (!activeInventories.length) return 0;
        
        const touched = activeInventories.filter((i: any) => i.status === 'controlado' || i.status === 'por_controlar').length;
        return Math.round((touched / activeInventories.length) * 100);
    }, [activeInventories]);

    return {
        inventories,
        activeInventories,
        config,
        metrics,
        globalProgress,
        assignedDays: configDays,
        cycleStartDate: configStartDate,
        updateConfig,
        isLocked: lockStatus.isLocked,
        lockReason: lockStatus.reason,
        toggleLock,
        isLoading,
        checkIsDischarged
    };
}