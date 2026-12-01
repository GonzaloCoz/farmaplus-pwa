import React, { createContext, useContext, useState, useEffect } from 'react';
import { notify } from "@/lib/notifications";
import { supabase, setSupabaseBranchHeader } from "@/integrations/supabase/client";
import { permissionsService } from "@/services/permissionsService";

export interface User {
    id: string;
    username: string;
    name: string;
    role: 'admin' | 'branch' | 'mod';
    branchName?: string;
    branchId?: string;
    branchSheet?: string;
    permissions?: string[];
    assignedBranches?: string[];
    avatarUrl?: string | null;
    avatarMode?: 'initials' | 'photo';
}

interface UserContextType {
    user: User | null;
    login: (username: string, password?: string) => Promise<boolean>;
    selectBranch: (branchName: string) => Promise<void>;
    clearBranchSelection: () => void;
    updateUser: (partial: Partial<User>) => void;
    logout: () => void;
    isLoading: boolean;
    allBranches: string[];
}

const UserContext = createContext<UserContextType | undefined>(undefined);

function isInvalidSessionError(error: any): boolean {
    if (!error) return false;
    const status = Number(error.status ?? error.statusCode ?? 0);
    if (status === 401 || status === 403) return true;
    const name = String(error.name || '').toLowerCase();
    const msg = String(error.message || '').toLowerCase();
    const code = String(error.code || '').toLowerCase();
    if (name.includes('authsessionmissing')) return true;
    return (
        code === 'session_not_found' ||
        code === 'refresh_token_not_found' ||
        code === 'bad_jwt' ||
        code === 'user_not_found' ||
        msg.includes('auth session missing') ||
        msg.includes('invalid jwt') ||
        msg.includes('jwt expired') ||
        msg.includes('invalid refresh token') ||
        msg.includes('refresh token not found') ||
        msg.includes('session from session_id claim') ||
        msg.includes('user from sub claim')
    );
}

export function UserProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [allBranches, setAllBranches] = useState<string[]>([]);

    useEffect(() => {
        let cancelled = false;

        const clearGhostSession = (showNotice: boolean) => {
            if (cancelled) return;
            const hadStored = Boolean(localStorage.getItem('farmaplus_user'));
            setUser(null);
            setSupabaseBranchHeader(null);
            localStorage.removeItem('farmaplus_user');
            void supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            if (showNotice && hadStored) {
                notify.warning("Sesión expirada", "Volvé a iniciar sesión para continuar.", { id: 'session-expired' });
            }
        };

        const storedUser = localStorage.getItem('farmaplus_user');
        let parsedStored: User | null = null;
        if (storedUser) {
            try {
                parsedStored = JSON.parse(storedUser);
                setSupabaseBranchHeader(parsedStored?.branchName || parsedStored?.branchSheet || null);
                setUser(parsedStored);
            } catch {
                localStorage.removeItem('farmaplus_user');
                setSupabaseBranchHeader(null);
            }
        }
        setIsLoading(false);

        // Revalidar sesión, rol, permisos y sucursal (evita sesiones fantasma en localStorage)
        if (parsedStored) {
            (async () => {
                try {
                    // 1. Verificación local inmediata de sesión (funciona incluso sin internet)
                    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
                    if (sessionError && isInvalidSessionError(sessionError)) {
                        clearGhostSession(true);
                        return;
                    }
                    if (!sessionData?.session) {
                        clearGhostSession(true);
                        return;
                    }

                    // Si el dispositivo está offline, conservar sesión local válida para el Colector
                    if (typeof navigator !== 'undefined' && !navigator.onLine) {
                        return;
                    }

                    // 2. Verificación remota contra el servidor de autenticación
                    const { data: authData, error: authError } = await supabase.auth.getUser();
                    if (authError) {
                        if (isInvalidSessionError(authError)) {
                            clearGhostSession(true);
                        }
                        return;
                    }
                    if (!authData?.user) {
                        clearGhostSession(true);
                        return;
                    }

                    const { data: profileData, error: profileError } = await supabase
                        .from('profiles')
                        .select(`*, branches (name)`)
                        .eq('id', authData.user.id)
                        .maybeSingle();

                    if (profileError) {
                        if (isInvalidSessionError(profileError)) {
                            clearGhostSession(true);
                        }
                        return;
                    }
                    if (!profileData) {
                        clearGhostSession(true);
                        return;
                    }
                    const profile = profileData as any;

                    if (profile.active === false && profile.role !== 'admin') {
                        clearGhostSession(false);
                        await supabase.auth.signOut();
                        return;
                    }

                    const trueRole = (profile.role as 'admin' | 'branch' | 'mod') || 'branch';
                    const [zonalResponse, permissions] = await Promise.all([
                        trueRole === 'mod'
                            ? (supabase as any).from('zonal_branches').select(`branches (name)`).eq('zonal_id', profile.id)
                            : Promise.resolve({ data: [] }),
                        permissionsService.getRolePermissions(trueRole)
                    ]);

                    let assignedBranches: string[] = [];
                    if (zonalResponse.data && zonalResponse.data.length > 0) {
                        assignedBranches = zonalResponse.data.map((zb: any) => zb.branches?.name).filter(Boolean);
                    }

                    const finalPermissions = [...permissions];
                    if (profile.username === 'gcoz' && !finalPermissions.includes('MANAGE_USERS')) {
                        finalPermissions.push('MANAGE_USERS');
                    }

                    const defaultBranchName = profile.branches?.name || 'Casa Central';
                    const canSwitchBranch = trueRole === 'admin' || trueRole === 'mod';

                    const verifiedUser: User = {
                        id: profile.id,
                        username: profile.username,
                        name: profile.full_name || profile.username,
                        role: trueRole,
                        branchName: canSwitchBranch ? (parsedStored?.branchName || defaultBranchName) : defaultBranchName,
                        branchId: canSwitchBranch ? (parsedStored?.branchId || profile.branch_id) : profile.branch_id,
                        branchSheet: canSwitchBranch ? (parsedStored?.branchSheet || defaultBranchName) : defaultBranchName,
                        permissions: finalPermissions,
                        assignedBranches: assignedBranches || [],
                        avatarUrl: profile.avatar_url !== undefined ? profile.avatar_url : parsedStored?.avatarUrl,
                        avatarMode: (localStorage.getItem(`app-avatar-mode:${profile.id}`) as 'initials' | 'photo' | null)
                            || (profile.avatar_mode === 'photo' || profile.avatar_mode === 'initials' ? profile.avatar_mode : parsedStored?.avatarMode)
                    };

                    if (cancelled) return;
                    setSupabaseBranchHeader(verifiedUser.branchName || verifiedUser.branchSheet || null);
                    const serializedVerified = JSON.stringify(verifiedUser);
                    if (serializedVerified !== storedUser) {
                        setUser(verifiedUser);
                        localStorage.setItem('farmaplus_user', serializedVerified);
                    }
                } catch (err) {
                    if (isInvalidSessionError(err)) {
                        clearGhostSession(true);
                    } else {
                        console.warn("[UserContext] No se pudo revalidar perfil en segundo plano:", err);
                    }
                }
            })();
        }

        // Escuchar cierres/expiraciones de sesión en tiempo real (otra pestaña o refresh fallido)
        const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
            if (cancelled) return;
            if (event === 'SIGNED_OUT' || (!session && event === 'TOKEN_REFRESHED')) {
                if (localStorage.getItem('farmaplus_user')) {
                    clearGhostSession(true);
                } else {
                    setUser(null);
                }
            }
        });

        return () => {
            cancelled = true;
            authListener?.subscription?.unsubscribe();
        };
    }, []);

    useEffect(() => {
        supabase
            .from('branches')
            .select('name')
            .then(({ data, error }) => {
                if (error) {
                    console.error("[UserContext] Error loading branches:", error);
                } else if (data) {
                    setAllBranches(data.map(b => b.name).sort());
                }
            });
    }, []);

    const login = async (usernameInput: string, passwordInput?: string): Promise<boolean> => {
        setIsLoading(true);
        const normalizedInput = usernameInput.toLowerCase().trim().replace(/\s+/g, '');

        try {
            const email = normalizedInput.includes('@')
                ? normalizedInput
                : `${normalizedInput}@farmaplus.system`;

            if (!passwordInput || passwordInput.length === 0) {
                setIsLoading(false);
                return false;
            }

            const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
                email,
                password: passwordInput,
            });

            if (authError || !authData.user) {
                console.warn("[Login] Auth failed:", authError?.message);
                setIsLoading(false);
                return false;
            }

            const { data: profileData, error: profileError } = await supabase
                .from('profiles')
                .select(`*, branches (name)`)
                .eq('id', authData.user.id)
                .maybeSingle();

            if (!profileData || profileError) {
                console.warn("[Login] Profile not found");
                setIsLoading(false);
                return false;
            }

            const profile = profileData as any;

            if (profile.active === false && profile.role !== 'admin') {
                notify.error("Acceso Denegado", "Tu cuenta se encuentra inactiva.");
                setIsLoading(false);
                return false;
            }

            const [zonalResponse, permissions] = await Promise.all([
                profile.role === 'mod'
                    ? (supabase as any).from('zonal_branches').select(`branches (name)`).eq('zonal_id', profile.id)
                    : Promise.resolve({ data: [] }),
                permissionsService.getRolePermissions(profile.role || 'branch')
            ]);

            let assignedBranches: string[] = [];
            if (zonalResponse.data && zonalResponse.data.length > 0) {
                assignedBranches = zonalResponse.data.map((zb: any) => zb.branches?.name).filter(Boolean);
            }

            const finalPermissions = [...permissions];
            if (profile.username === 'gcoz' && !finalPermissions.includes('MANAGE_USERS')) {
                finalPermissions.push('MANAGE_USERS');
            }

            const newUser: User = {
                id: profile.id,
                username: profile.username,
                name: profile.full_name || profile.username,
                role: (profile.role as 'admin' | 'branch' | 'mod') || 'branch',
                branchName: profile.branches?.name || 'Casa Central',
                branchId: profile.branch_id,
                branchSheet: profile.branches?.name || 'Casa Central',
                permissions: finalPermissions,
                assignedBranches: assignedBranches || [],
                avatarUrl: profile.avatar_url ?? null,
                avatarMode: profile.avatar_mode === 'photo' ? 'photo' : profile.avatar_mode === 'initials' ? 'initials' : undefined
            };

            persistUser(newUser);
            return true;
        } catch (e) {
            console.error("[Login] Error:", e);
            setIsLoading(false);
            return false;
        }
    };

    useEffect(() => {
        setSupabaseBranchHeader(user?.branchName || user?.branchSheet || null);
    }, [user?.branchName, user?.branchSheet]);

    const persistUser = (user: User) => {
        setSupabaseBranchHeader(user.branchName || user.branchSheet || null);
        setUser(user);
        localStorage.setItem('farmaplus_user', JSON.stringify(user));
        setIsLoading(false);
    };

    const updateUser = (partial: Partial<User>) => {
        setUser((prev) => {
            if (!prev) return prev;
            const next = { ...prev, ...partial };
            setSupabaseBranchHeader(next.branchName || next.branchSheet || null);
            localStorage.setItem('farmaplus_user', JSON.stringify(next));
            return next;
        });
    };

    const selectBranch = async (branchName: string) => {
        if (!user) return;

        try {
            const { data } = await supabase
                .from('branches')
                .select('id')
                .eq('name', branchName)
                .maybeSingle();

            const updatedUser = { 
                ...user, 
                branchName, 
                branchSheet: branchName,
                branchId: data?.id || user.branchId 
            };
            persistUser(updatedUser);
            notify.success("Sucursal Seleccionada", `Ahora estás visualizando los datos de: ${branchName}`);
        } catch (error) {
            console.error('Error selecting branch:', error);
            const updatedUser = { ...user, branchName, branchSheet: branchName };
            persistUser(updatedUser);
        }
    };

    const clearBranchSelection = () => {
        if (!user) return;
        const updatedUser = { ...user, branchName: 'Casa Central', branchSheet: 'Casa Central' };
        persistUser(updatedUser);
        notify.info("Vista Restaurada", "Has regresado a la vista de Administrador.");
    };

    const logout = async () => {
        setUser(null);
        setSupabaseBranchHeader(null);
        localStorage.removeItem('farmaplus_user');
        await supabase.auth.signOut();
        notify.info("Sesión Cerrada", "Has cerrado sesión correctamente.");
    };

    return (
        <UserContext.Provider value={{ 
            user, 
            login, 
            selectBranch, 
            clearBranchSelection, 
            updateUser,
            logout, 
            isLoading, 
            allBranches: user?.role === 'admin' ? allBranches : allBranches.filter(b => b.toLowerCase() !== 'devotox') 
        }}>
            {children}
        </UserContext.Provider>
    );
}

export function useUser() {
    const context = useContext(UserContext);
    if (context === undefined) {
        throw new Error('useUser must be used within a UserProvider');
    }
    return context;
}
