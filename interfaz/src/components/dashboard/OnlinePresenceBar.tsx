import { useMemo } from "react";
import { motion } from "motion/react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipGroup } from "@/components/ui/tooltip";
import { spring } from "@/lib/springs";
import { useSurface } from "@/lib/surface-context";
import { useUser } from "@/contexts/UserContext";
import { useOnlinePresence, type OnlinePresenceUser } from "@/hooks/useOnlinePresence";

interface PresenceDisplayUser extends OnlinePresenceUser {
  roleLabel: string;
  color: string;
}

const MAX_VISIBLE_AVATARS = 4;

const AVATAR_COLORS = [
  "#2563EB",
  "#00B4D8",
  "#10B981",
  "#6366F1",
  "#8B5CF6",
  "#0EA5E9",
  "#14B8A6",
];

function getInitials(name: string): string {
  const parts = (name || "")
    .replace(/^(Farmacia|Sucursal)\s+/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function pickColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function getRoleLabel(role: OnlinePresenceUser["role"]): string {
  if (role === "admin") return "Admin";
  if (role === "mod") return "Zonal";
  return "Sucursal";
}

interface PresenceClusterProps {
  title: string;
  users: PresenceDisplayUser[];
}

function PresenceCluster({ title, users }: PresenceClusterProps) {
  const surfaceLevel = useSurface();
  const ringStyle = { boxShadow: `0 0 0 2px var(--surface-${surfaceLevel})` };
  const visible = users.slice(0, MAX_VISIBLE_AVATARS);
  const hidden = users.slice(MAX_VISIBLE_AVATARS);
  const overflow = hidden.length;

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      {visible.length > 0 && (
        <TooltipGroup>
          <div className="flex items-center gap-2">
            <div className="flex items-center -space-x-2">
              {visible.map((u, idx) => (
                <Tooltip
                  key={u.id}
                  content={u.role === "branch" ? u.name : `${u.name} · ${u.roleLabel}`}
                  side="bottom"
                  hoverable={false}
                >
                  <motion.div
                    whileHover={{ y: -2 }}
                    transition={spring.fast}
                    className="relative"
                    style={{ zIndex: MAX_VISIBLE_AVATARS - idx }}
                  >
                    <Avatar className="size-8" style={ringStyle}>
                      {u.avatarUrl ? <AvatarImage src={u.avatarUrl} alt={u.name} /> : null}
                      <AvatarFallback
                        className="text-[11px] font-semibold text-white"
                        style={{ backgroundColor: u.color }}
                      >
                        {getInitials(u.name)}
                      </AvatarFallback>
                    </Avatar>
                  </motion.div>
                </Tooltip>
              ))}
            </div>

            {overflow > 0 && (
              <Tooltip
                content={hidden.map((u) => u.name).join(", ")}
                side="bottom"
                hoverable={false}
              >
                <div className="flex size-8 items-center justify-center rounded-full bg-foreground/[0.08] text-[11px] font-medium tabular-nums text-foreground">
                  +{overflow}
                </div>
              </Tooltip>
            )}
          </div>
        </TooltipGroup>
      )}

      <div className="flex flex-col leading-tight min-w-0">
        <span className="text-[11px] text-muted-foreground truncate">
          {title}
        </span>
        <span className="text-xs font-medium tabular-nums text-foreground">
          {users.length} online
        </span>
      </div>
    </div>
  );
}

export function OnlinePresenceBar() {
  const { user } = useUser();
  const liveUsers = useOnlinePresence((s) => s.users);

  const { staffOnline, branchesOnline } = useMemo(() => {
    const byId = new Map<string, OnlinePresenceUser>();
    for (const u of liveUsers) {
      byId.set(u.id, u);
    }

    // Incluir al usuario actual de inmediato mientras conecta el canal (evita parpadeo en 0)
    if (user && !byId.has(user.id)) {
      byId.set(user.id, {
        id: user.id,
        name:
          user.role === "branch"
            ? user.branchName || user.name || user.username
            : user.name || user.username,
        role: user.role,
        branchName: user.branchName,
        avatarUrl: user.avatarMode === "photo" && user.avatarUrl ? user.avatarUrl : null,
      });
    }

    const staff: PresenceDisplayUser[] = [];
    const branches: PresenceDisplayUser[] = [];

    for (const u of byId.values()) {
      const display: PresenceDisplayUser = {
        ...u,
        roleLabel: getRoleLabel(u.role),
        color: pickColor(u.id || u.name),
      };
      if (u.role === "branch") {
        branches.push(display);
      } else {
        staff.push(display);
      }
    }

    const sortStable = (a: PresenceDisplayUser, b: PresenceDisplayUser) => {
      if (user?.id) {
        if (a.id === user.id) return -1;
        if (b.id === user.id) return 1;
      }
      return a.name.localeCompare(b.name, "es");
    };

    staff.sort(sortStable);
    branches.sort(sortStable);

    return { staffOnline: staff, branchesOnline: branches };
  }, [liveUsers, user]);

  return (
    <div className="flex flex-wrap items-center gap-4">
      <PresenceCluster title="Sucursales" users={branchesOnline} />
      <div className="hidden sm:block h-7 w-px bg-border/60" aria-hidden="true" />
      <PresenceCluster title="Equipo" users={staffOnline} />
    </div>
  );
}
