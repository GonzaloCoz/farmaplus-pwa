import { useEffect, useState, useRef } from 'react';
import { useAppVersion } from '@/hooks/useAppVersion';
import { sileo } from '@/components/ui/sileo';
import { Button } from '@/components/ui/button';
import { BookOpen01 as BookOpen } from '@untitledui/icons';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
    DialogClose,
} from '@/components/ui/dialog';

const ACKNOWLEDGED_VERSION_KEY = 'farmaplus_acknowledged_version';

class DesktopUpdateUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DesktopUpdateUnavailableError';
    }
}

const formatVersionLabel = (version: string) =>
    /^v/i.test(version.trim()) ? version.trim() : `v${version.trim()}`;

const reloadWithCacheBust = () => {
    const u = new URL(window.location.href);
    u.searchParams.set('update', String(Date.now()));
    window.location.replace(u.toString());
};

export function AppUpdater() {
    const {
        isUpdateAvailable,
        latestVersion,
        checkForUpdates,
        setupRealtimeSubscription,
        cleanupSubscription
    } = useAppVersion();

    const [showChangelog, setShowChangelog] = useState(false);
    const [changelogNotes, setChangelogNotes] = useState<string>('');
    const reloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isUpdatingRef = useRef(false);

    useEffect(() => {
        checkForUpdates();
        setupRealtimeSubscription();
        return () => {
            cleanupSubscription();
            if (reloadTimeoutRef.current) clearTimeout(reloadTimeoutRef.current);
        };
    }, []);

    // Check if this version was already acknowledged
    const isAcknowledged = latestVersion
        ? localStorage.getItem(ACKNOWLEDGED_VERSION_KEY) === latestVersion.version
        : false;

    const handleUpdate = () => {
        if (!latestVersion || isUpdatingRef.current) return;
        isUpdatingRef.current = true;

        const targetVersion = latestVersion.version;
        const versionLabel = formatVersionLabel(targetVersion);
        setChangelogNotes(latestVersion.release_notes || 'Optimización del sistema y corrección de errores.');

        const updatePromise = (async (): Promise<'web' | 'desktop'> => {
            const isDesktop =
                typeof window !== 'undefined' &&
                ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

            if (isDesktop) {
                try {
                    const { check } = await import('@tauri-apps/plugin-updater');
                    const { relaunch } = await import('@tauri-apps/plugin-process');
                    const update = await check();
                    if (!update) {
                        throw new DesktopUpdateUnavailableError(
                            'La actualización automática de escritorio no está disponible en este momento. Solicita el instalador actualizado a soporte.'
                        );
                    }
                    try {
                        const { invoke } = await import('@tauri-apps/api/core');
                        await invoke('preparar_cierre_actualizacion');
                    } catch {
                        // Best-effort: permitir cierre limpio desde bandeja antes de instalar
                    }
                    await update.downloadAndInstall();
                    await relaunch();
                    return 'desktop';
                } catch (desktopErr) {
                    if (desktopErr instanceof DesktopUpdateUnavailableError) {
                        throw desktopErr;
                    }
                    console.error('Desktop updater unavailable:', desktopErr);
                    throw new DesktopUpdateUnavailableError(
                        'La actualización automática de escritorio no está disponible en este equipo. Solicita el instalador actualizado a soporte.'
                    );
                }
            }

            // 1. Limpiar Service Workers y CacheStorage de activos estáticos
            // (IMPORTANTE: Esto NO toca localStorage ni el almacenamiento local de sesión)
            try {
                if ('serviceWorker' in navigator) {
                    const registrations = await navigator.serviceWorker.getRegistrations();
                    for (const registration of registrations) {
                        await registration.unregister();
                    }
                }
                if ('caches' in window) {
                    const keys = await caches.keys();
                    await Promise.all(keys.map(key => caches.delete(key)));
                }
            } catch (cacheErr) {
                console.warn('Error purgando cache de assets:', cacheErr);
            }

            // Pausa breve para feedback visual en modo Web
            await new Promise(resolve => setTimeout(resolve, 1500));
            return 'web';
        })();

        sileo.promise(updatePromise, {
            loading: {
                id: "app-updater-toast",
                title: "Instalando versión",
                description: `Descargando ${versionLabel} y aplicando cambios...`,
            },
            success: (mode) => {
                if (mode === 'desktop') {
                    return {
                        title: "Actualización instalada",
                        description: "Reiniciando la aplicación...",
                    };
                }
                return {
                    title: "Actualización exitosa",
                    description: "Aplicación actualizada correctamente.",
                    button: {
                        title: "Ver novedades",
                        onClick: () => {
                            // Cancel automatic reload
                            if (reloadTimeoutRef.current) {
                                clearTimeout(reloadTimeoutRef.current);
                                reloadTimeoutRef.current = null;
                            }
                            // Open the dialog
                            setShowChangelog(true);
                        }
                    }
                };
            },
            error: (err) => {
                if (err instanceof DesktopUpdateUnavailableError) {
                    return {
                        title: "Actualización automática no disponible",
                        description: err.message,
                        duration: 10000,
                    };
                }
                return {
                    title: "Error al actualizar",
                    description: "No se pudo completar la actualización automática.",
                    duration: 8000,
                    button: {
                        title: "Recargar ahora",
                        onClick: reloadWithCacheBust,
                    },
                };
            }
        });

        updatePromise
            .then((mode) => {
                if (mode === 'web') {
                    localStorage.setItem(ACKNOWLEDGED_VERSION_KEY, targetVersion);
                    // Automatic reload in 6 seconds if they don't click "Ver novedades"
                    reloadTimeoutRef.current = setTimeout(() => {
                        reloadWithCacheBust();
                    }, 6000);
                }
            })
            .catch(() => {
                // El error ya se muestra en el toast sin forzar recarga ni marcar como actualizada
            })
            .finally(() => {
                isUpdatingRef.current = false;
            });
    };

    const handleCloseChangelog = () => {
        setShowChangelog(false);
        // Reload immediately with cache-busting query param before hash
        reloadWithCacheBust();
    };

    useEffect(() => {
        if (isUpdateAvailable && latestVersion && !isAcknowledged) {
            const versionLabel = formatVersionLabel(latestVersion.version);
            sileo.info({
                id: "app-updater-toast",
                title: "Actualización disponible",
                description: `Nueva versión ${versionLabel} lista para aplicar.`,
                duration: null, // Keep open until action
                button: {
                    title: "Actualizar ahora",
                    onClick: handleUpdate
                }
            });
        }
    }, [isUpdateAvailable, latestVersion, isAcknowledged]);

    return (
        <Dialog open={showChangelog} onOpenChange={(open) => !open && handleCloseChangelog()}>
            <DialogContent size="lg">
                <DialogHeader>
                    <div className="flex items-center gap-4">
                        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-foreground text-background">
                            <BookOpen className="w-5 h-5" />
                        </div>
                        <div>
                            <DialogTitle>Novedades de la actualización</DialogTitle>
                            <DialogDescription>
                                Se aplicaron los siguientes cambios en esta versión:
                            </DialogDescription>
                        </div>
                    </div>
                </DialogHeader>
                
                <div className="px-6 py-2">
                    <div className="text-[13px] text-muted-foreground whitespace-pre-wrap leading-relaxed max-h-[220px] overflow-y-auto pr-1">
                        {changelogNotes}
                    </div>
                </div>

                <DialogFooter>
                    <DialogClose render={<Button variant="ghost" onClick={handleCloseChangelog} />}>
                        Entendido
                    </DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
