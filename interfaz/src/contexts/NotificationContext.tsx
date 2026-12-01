
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from "@/integrations/supabase/client";
import { useUser } from './UserContext';
import { Notification, notificationService } from '@/services/notifications.service';
import { calendarEventsService } from '@/services/calendarEventsService';
import { notify } from '@/lib/notifications';

const NOTIFICATION_COLUMNS = 'id, created_at, user_id, type, category, title, message, is_read, metadata';

function getCalendarEventId(n: Notification): string | null {
    if (n.category !== 'CALENDARIO' || !n.metadata || typeof n.metadata !== 'object') {
        return null;
    }
    const eventId = (n.metadata as Record<string, unknown>).event_id;
    return typeof eventId === 'string' && eventId.length > 0 ? eventId : null;
}

function isDeletedEventNotification(n: Notification): boolean {
    if (!n.metadata || typeof n.metadata !== 'object') return false;
    return Boolean((n.metadata as Record<string, unknown>).event_deleted);
}

async function fetchExistingCalendarEventIds(eventIds: string[]): Promise<Set<string>> {
    if (eventIds.length === 0) return new Set();
    const { data, error } = await supabase
        .from('calendar_events')
        .select('id')
        .in('id', eventIds);

    if (!error && data) {
        return new Set(data.map((ev) => ev.id));
    }

    const activeEvents = await calendarEventsService.list();
    return new Set(activeEvents.map((ev) => ev.id));
}

async function purgeOrphanNotificationRows(orphans: Notification[]): Promise<void> {
    if (orphans.length === 0) return;
    const ids = orphans.map((n) => n.id);
    try {
        await supabase.from('notifications').delete().in('id', ids);
    } catch {
        // ignore cleanup warnings
    }
}

interface NotificationContextType {
    notifications: Notification[];
    unreadCount: number;
    markAsRead: (id: string) => Promise<void>;
    markAllAsRead: () => Promise<void>;
    deleteNotification: (id: string) => Promise<void>;
    loading: boolean;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export function NotificationProvider({ children }: { children: React.ReactNode }) {
    const { user } = useUser();
    const userId = user?.id;
    const [notifications, setNotifications] = useState<Notification[]>([]);
    const [loading, setLoading] = useState(true);
    const notificationsRef = useRef<Notification[]>(notifications);
    notificationsRef.current = notifications;

    const hasCalendarNotifications = useMemo(
        () => notifications.some((n) => !isDeletedEventNotification(n) && getCalendarEventId(n) !== null),
        [notifications]
    );

    const reconcileCalendarNotifications = useCallback(async (items: Notification[]) => {
        const visible = items.filter((n) => !isDeletedEventNotification(n));
        const eventIds = Array.from(
            new Set(
                visible
                    .map(getCalendarEventId)
                    .filter((eventId): eventId is string => eventId !== null)
            )
        );
        if (eventIds.length === 0) return visible;

        try {
            const activeIds = await fetchExistingCalendarEventIds(eventIds);
            const orphans: Notification[] = [];
            const valid = visible.filter((n) => {
                const eventId = getCalendarEventId(n);
                if (!eventId) return true;
                if (activeIds.has(eventId)) return true;
                orphans.push(n);
                return false;
            });
            if (orphans.length > 0) {
                void purgeOrphanNotificationRows(orphans);
            }
            return valid;
        } catch {
            return visible;
        }
    }, []);

    // Load initial notifications & subscribe to user's own notifications channel
    useEffect(() => {
        if (!userId) {
            setNotifications([]);
            setLoading(false);
            return;
        }

        let cancelled = false;

        const loadNotifications = async () => {
            setLoading(true);
            const { data, error } = await supabase
                .from('notifications')
                .select(NOTIFICATION_COLUMNS)
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(50); // Last 50 notifications

            if (error) {
                console.error("Error loading notifications:", error);
            } else {
                const raw = (data as unknown as Notification[]).filter(
                    (n) => !isDeletedEventNotification(n)
                );
                if (!cancelled) setNotifications(raw);
                const reconciled = await reconcileCalendarNotifications(raw);
                if (!cancelled) setNotifications(reconciled);
            }
            if (!cancelled) setLoading(false);
        };

        void loadNotifications();

        // Subscribe to realtime changes scoped per user
        const channel = supabase
            .channel(`notifications-changes-${userId}`)
            .on(
                'postgres_changes',
                {
                    event: '*', // INSERT, UPDATE, DELETE
                    schema: 'public',
                    table: 'notifications',
                    filter: `user_id=eq.${userId}`
                },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newNotif = payload.new as Notification;
                        if (isDeletedEventNotification(newNotif)) return;
                        setNotifications(prev => prev.some(n => n.id === newNotif.id) ? prev : [newNotif, ...prev]);
                        // Show custom notification toast
                        const notifType = newNotif.type || 'info';
                        const notifyFn = notifType === 'error' ? notify.error
                            : notifType === 'warning' ? notify.warning
                                : notifType === 'success' ? notify.success
                                    : notify.info;
                        notifyFn(newNotif.title, newNotif.message);
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as Notification;
                        if (isDeletedEventNotification(updated)) {
                            setNotifications(prev => prev.filter(n => n.id !== updated.id));
                            return;
                        }
                        setNotifications(prev => prev.map(n => n.id === updated.id ? updated : n));
                    } else if (payload.eventType === 'DELETE') {
                        const deleted = payload.old as Notification;
                        setNotifications(prev => prev.filter(n => n.id !== deleted.id));
                    }
                }
            )
            .subscribe();

        return () => {
            cancelled = true;
            supabase.removeChannel(channel);
        };
    }, [userId, reconcileCalendarNotifications]);

    // Solo suscribir cambios de calendar_events si existen notificaciones CALENDARIO activas
    useEffect(() => {
        if (!userId || !hasCalendarNotifications) return;

        let cancelled = false;

        const unsubscribeCalendar = calendarEventsService.subscribe(async () => {
            if (cancelled) return;
            const currentEventIds = Array.from(
                new Set(
                    notificationsRef.current
                        .filter((n) => !isDeletedEventNotification(n))
                        .map(getCalendarEventId)
                        .filter((eventId): eventId is string => eventId !== null)
                )
            );
            if (currentEventIds.length === 0) return;

            try {
                const activeIds = await fetchExistingCalendarEventIds(currentEventIds);
                if (cancelled) return;
                setNotifications((prev) => {
                    const orphans: Notification[] = [];
                    const next = prev.filter((n) => {
                        if (isDeletedEventNotification(n)) return false;
                        const eventId = getCalendarEventId(n);
                        if (!eventId || activeIds.has(eventId)) return true;
                        orphans.push(n);
                        return false;
                    });
                    if (orphans.length > 0) {
                        void purgeOrphanNotificationRows(orphans);
                    }
                    return next;
                });
            } catch {
                // ignore transient network errors
            }
        });

        return () => {
            cancelled = true;
            unsubscribeCalendar();
        };
    }, [userId, hasCalendarNotifications]);

    const unreadCount = notifications.filter(n => !n.is_read).length;

    const markAsRead = async (id: string) => {
        // Optimistic update
        setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: true } : n));
        try {
            await notificationService.markAsRead(id);
        } catch (e) {
            // Revert if error? For now simple log
            console.error("Error marking as read", e);
        }
    };

    const markAllAsRead = async () => {
        // Optimistic
        setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
        try {
            await notificationService.markAllAsRead();
        } catch (e) {
            console.error("Error marking all as read", e);
        }
    };

    const deleteNotification = async (id: string) => {
        // Optimistic removal
        setNotifications(prev => prev.filter(n => n.id !== id));
        try {
            await notificationService.deleteNotification(id);
        } catch (e) {
            console.error("Error deleting notification", e);
        }
    };

    return (
        <NotificationContext.Provider value={{
            notifications,
            unreadCount,
            markAsRead,
            markAllAsRead,
            deleteNotification,
            loading
        }}>
            {children}
        </NotificationContext.Provider>
    );
}

export const useNotifications = () => {
    const context = useContext(NotificationContext);
    if (context === undefined) {
        throw new Error('useNotifications must be used within a NotificationProvider');
    }
    return context;
};
