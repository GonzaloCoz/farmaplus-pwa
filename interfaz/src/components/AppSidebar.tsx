import { Fragment, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip } from "@/components/ui/tooltip";
import { spring } from "@/lib/springs";
import { cn } from "@/lib/utils";
import { useUser } from "@/contexts/UserContext";
import { notify } from "@/lib/notifications";
import { SIDEBAR_MENU_ITEMS } from "@/config/navigation";

// 56px: px-2 (8px × 2) + 40px button (pl-3 12px + 16px icon + pr-3 12px)
const COLLAPSED_WIDTH = "3.5rem";

const fixedStrokeCache = new WeakMap<React.ComponentType<any>, React.ComponentType<any>>();
function withFixedStroke(Icon: React.ComponentType<any>) {
  let Wrapped = fixedStrokeCache.get(Icon);
  if (!Wrapped) {
    Wrapped = function FixedStrokeIcon({ strokeWidth: _ignored, ...props }: any) {
      return <Icon {...props} strokeWidth={1.5} />;
    };
    fixedStrokeCache.set(Icon, Wrapped);
  }
  return Wrapped;
}

export function AppSidebar() {
  const { user } = useUser();
  const location = useLocation();
  const navigate = useNavigate();
  const { open, width } = useSidebar();
  const reduceMotion = useReducedMotion() ?? false;

  const filteredMenuItems = useMemo(() => {
    return SIDEBAR_MENU_ITEMS.filter((item) => {
      if (item.onlyUsername) {
        return user?.username?.toLowerCase() === item.onlyUsername;
      }
      if (!item.roles) return true;
      return user?.role ? (item.roles as readonly string[]).includes(user.role) : false;
    });
  }, [user?.role, user?.username]);

  const isRouteActive = (url: string) => {
    if (url === "/") return location.pathname === "/";
    return location.pathname === url || location.pathname.startsWith(`${url}/`);
  };

  return (
    <motion.aside
      data-slot="sidebar"
      data-state={open ? "expanded" : "collapsed"}
      className="hidden lg:flex shrink-0 flex-col h-full overflow-hidden [--scroll-divider-inset:8px]"
      initial={false}
      animate={{ width: open ? width : COLLAPSED_WIDTH }}
      transition={reduceMotion ? { duration: 0 } : open ? spring.slow : spring.slow.exit}
    >
      <SidebarContent>
        <SidebarGroup className="px-2 pt-4 pb-2">
          <SidebarMenu className="gap-1">
            {filteredMenuItems.map((item, idx) => {
              const prevGroup = idx > 0 ? filteredMenuItems[idx - 1].group : item.group;
              const isNewGroup = idx > 0 && item.group !== prevGroup;

              return (
                <Fragment key={item.title}>
                  {isNewGroup && (
                    <li
                      role="separator"
                      aria-hidden="true"
                      className="my-2 px-2 list-none"
                    >
                      <div className="h-px w-full bg-border/60" />
                    </li>
                  )}
                  <Tooltip
                    content={item.title}
                    side="right"
                    sideOffset={10}
                    hoverable={false}
                    forceOpen={open ? false : undefined}
                  >
                    <SidebarMenuItem className="[--row-h:28px]">
                      <SidebarMenuButton
                        icon={withFixedStroke(item.icon)}
                        isActive={!item.action && isRouteActive(item.url)}
                        aria-label={item.title}
                        className={cn(
                          "h-7 overflow-hidden",
                          open
                            ? "w-full pl-3 gap-2.5"
                            : "w-7 mx-auto pl-1.5 pr-1.5 gap-0"
                        )}
                        onClick={() => {
                          if (item.action === "open-chat") {
                            window.dispatchEvent(new CustomEvent("miplus:open-chat-context"));
                            return;
                          }
                          if (item.comingSoon) {
                            notify.info(
                              "Próximamente",
                              "Esta herramienta estará disponible muy pronto.",
                              { id: "blocked-feature" }
                            );
                            return;
                          }
                          navigate(item.url);
                        }}
                      >
                        <span
                          className={cn(
                            "truncate transition-opacity duration-80",
                            open ? "opacity-100" : "opacity-0"
                          )}
                        >
                          {item.title}
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </Tooltip>
                </Fragment>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
    </motion.aside>
  );
}
