import { create } from "zustand";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { User } from "@/contexts/UserContext";

export interface OnlinePresenceUser {
  id: string;
  name: string;
  role: "admin" | "mod" | "branch";
  branchName?: string;
  avatarUrl?: string | null;
}

interface OnlinePresenceState {
  users: OnlinePresenceUser[];
  connected: boolean;
}

const CHANNEL_NAME = "miplus:presence";

export const useOnlinePresence = create<OnlinePresenceState>(() => ({
  users: [],
  connected: false,
}));

const PRESENCE_SYNC_THROTTLE_MS = 1000;

let activeChannel: RealtimeChannel | null = null;
let activeKey: string | null = null;
let currentPayload: OnlinePresenceUser | null = null;
let isSubscribed = false;
let listenersBound = false;
let hasReceivedInitialSync = false;
let lastSyncAppliedAt = 0;
let syncThrottleTimer: ReturnType<typeof setTimeout> | null = null;

function buildPayload(user: User): OnlinePresenceUser {
  const displayName =
    user.role === "branch"
      ? user.branchName || user.name || user.username
      : user.name || user.username;

  return {
    id: user.id,
    name: displayName,
    role: user.role,
    branchName: user.branchName,
    avatarUrl: user.avatarMode === "photo" && user.avatarUrl ? user.avatarUrl : null,
  };
}

function payloadEquals(a: OnlinePresenceUser | null, b: OnlinePresenceUser | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.role === b.role &&
    a.branchName === b.branchName &&
    a.avatarUrl === b.avatarUrl
  );
}

function readPresenceUsers(channel: RealtimeChannel): OnlinePresenceUser[] {
  const state = channel.presenceState<OnlinePresenceUser>();
  const map = new Map<string, OnlinePresenceUser>();

  for (const [key, entries] of Object.entries(state)) {
    if (!entries || entries.length === 0) continue;
    const latest = entries[entries.length - 1];
    if (!latest?.id) continue;
    map.set(key, {
      id: latest.id,
      name: latest.name || "Usuario",
      role: latest.role === "admin" || latest.role === "mod" ? latest.role : "branch",
      branchName: latest.branchName,
      avatarUrl: latest.avatarUrl ?? null,
    });
  }

  return Array.from(map.values());
}

function bindWindowListeners() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;

  window.addEventListener("pagehide", () => {
    if (activeChannel && isSubscribed) {
      void activeChannel.untrack();
    }
  });

  window.addEventListener("online", () => {
    if (activeChannel && isSubscribed && currentPayload) {
      void activeChannel.track(currentPayload);
    }
  });
}

export function disconnectOnlinePresence(): void {
  const ch = activeChannel;
  activeChannel = null;
  activeKey = null;
  currentPayload = null;
  isSubscribed = false;
  hasReceivedInitialSync = false;
  lastSyncAppliedAt = 0;
  if (syncThrottleTimer) {
    clearTimeout(syncThrottleTimer);
    syncThrottleTimer = null;
  }

  if (ch) {
    try {
      void ch.untrack();
    } catch {
      // ignore
    }
    try {
      void supabase.removeChannel(ch);
    } catch {
      // ignore
    }
  }

  useOnlinePresence.setState({ users: [], connected: false });
}

export function syncOnlinePresence(user: User | null): void {
  if (!user) {
    disconnectOnlinePresence();
    return;
  }

  bindWindowListeners();
  const payload = buildPayload(user);

  // Mismo usuario ya conectado: solo re-track si cambió nombre, foto, rol o sucursal
  if (activeChannel && activeKey === user.id) {
    if (!payloadEquals(currentPayload, payload)) {
      currentPayload = payload;
      if (isSubscribed) {
        void activeChannel.track(payload);
      }
    }
    return;
  }

  disconnectOnlinePresence();
  activeKey = user.id;
  currentPayload = payload;

  const channel = supabase.channel(CHANNEL_NAME, {
    config: {
      presence: { key: user.id },
    },
  });

  activeChannel = channel;

  const applyPresenceSync = () => {
    if (activeChannel !== channel) return;
    lastSyncAppliedAt = Date.now();
    const users = readPresenceUsers(channel);
    useOnlinePresence.setState({ users });
  };

  channel
    .on("presence", { event: "sync" }, () => {
      if (activeChannel !== channel) return;

      // Primer sync instantáneo; las actualizaciones posteriores se regulan a ~1s
      if (!hasReceivedInitialSync) {
        hasReceivedInitialSync = true;
        applyPresenceSync();
        return;
      }

      const elapsed = Date.now() - lastSyncAppliedAt;
      if (elapsed >= PRESENCE_SYNC_THROTTLE_MS) {
        if (syncThrottleTimer) {
          clearTimeout(syncThrottleTimer);
          syncThrottleTimer = null;
        }
        applyPresenceSync();
        return;
      }

      if (!syncThrottleTimer) {
        syncThrottleTimer = setTimeout(() => {
          syncThrottleTimer = null;
          applyPresenceSync();
        }, PRESENCE_SYNC_THROTTLE_MS - elapsed);
      }
    })
    .subscribe((status) => {
      if (activeChannel !== channel) return;
      if (status === "SUBSCRIBED") {
        isSubscribed = true;
        useOnlinePresence.setState({ connected: true });
        if (currentPayload) {
          void channel.track(currentPayload);
        }
      } else if (status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        isSubscribed = false;
        useOnlinePresence.setState({ connected: false });
      }
    });
}
