import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw01 as RefreshCw } from '@untitledui/icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Props {
    children: ReactNode;
    fallback?: ReactNode;
}

interface State {
    hasError: boolean;
    error: Error | null;
}

const CHUNK_RELOAD_KEY = 'miplus_chunk_reloaded_at';
const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

function isChunkLoadError(error: Error | null): boolean {
    if (!error) return false;
    if (error.name === 'ChunkLoadError') return true;
    const message = (error.message || '').toLowerCase();
    return (
        message.includes('failed to fetch dynamically imported module') ||
        message.includes('error loading dynamically imported module') ||
        message.includes('importing a module script failed') ||
        message.includes('unable to preload css') ||
        message.includes('expected a javascript') ||
        message.includes('failed to load module script') ||
        message.includes('strict mime type checking') ||
        message.includes('loading chunk') ||
        message.includes('loading css chunk')
    );
}

function reloadWithCacheBust(): void {
    try {
        const u = new URL(window.location.href);
        u.searchParams.set('reload', String(Date.now()));
        window.location.replace(u.toString());
    } catch {
        window.location.reload();
    }
}

export class ErrorBoundary extends Component<Props, State> {
    public state: State = {
        hasError: false,
        error: null
    };

    public static getDerivedStateFromError(error: Error): State {
        return { hasError: true, error };
    }

    public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error('Error capturado por ErrorBoundary:', error, errorInfo);

        if (isChunkLoadError(error)) {
            try {
                const lastReloadRaw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
                const lastReload = lastReloadRaw ? Number(lastReloadRaw) : 0;
                const now = Date.now();
                if (!lastReload || Number.isNaN(lastReload) || now - lastReload > CHUNK_RELOAD_COOLDOWN_MS) {
                    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
                    reloadWithCacheBust();
                }
            } catch {
                // Evitar bucle infinito si sessionStorage no está disponible
            }
        }
    }

    private handleReset = () => {
        this.setState({ hasError: false, error: null });
        reloadWithCacheBust();
    };

    public render() {
        if (this.state.hasError) {
            if (this.props.fallback) {
                return this.props.fallback;
            }

            return (
                <div className="min-h-screen flex items-center justify-center p-4 bg-background">
                    <Card className="max-w-md w-full">
                        <CardHeader>
                            <div className="flex items-center gap-2 text-destructive">
                                <AlertTriangle className="w-6 h-6" />
                                <CardTitle>Algo salió mal</CardTitle>
                            </div>
                            <CardDescription>
                                La aplicación encontró un error inesperado
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {this.state.error && (
                                <div className="p-3 bg-muted rounded-md">
                                    <p className="text-sm font-mono text-muted-foreground">
                                        {this.state.error.message}
                                    </p>
                                </div>
                            )}
                            <Button onClick={this.handleReset} className="w-full">
                                <RefreshCw className="w-4 h-4 mr-2" />
                                Recargar Aplicación
                            </Button>
                        </CardContent>
                    </Card>
                </div>
            );
        }

        return this.props.children;
    }
}
