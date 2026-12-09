import React, { type ComponentType } from "react";
import {
  File02 as FileText,
  TrendUp01 as TrendingUp,
  Settings01 as Settings,
  ShieldTick as ShieldCheck,
  User01 as Users,
  Building01 as Building,
  LayoutGrid01 as LayoutGrid,
  BarChart01 as BarChart3,
} from "@untitledui/icons";
import { Terminal } from "lucide-react";
import { HugeiconsIcon } from "@hugeicons/react";
import Home12Icon from "@hugeicons/core-free-icons/Home12Icon";
import ChatIcon from "@hugeicons/core-free-icons/ChatIcon";
import CheckmarkSquare02Icon from "@hugeicons/core-free-icons/CheckmarkSquare02Icon";
import Presentation01Icon from "@hugeicons/core-free-icons/Presentation01Icon";
import GitCompareArrowsIcon from "@hugeicons/core-free-icons/GitCompareArrowsIcon";
import CatalogueIcon from "@hugeicons/core-free-icons/CatalogueIcon";
import DateTimeIcon from "@hugeicons/core-free-icons/DateTimeIcon";
import LicenseDraftIcon from "@hugeicons/core-free-icons/LicenseDraftIcon";
import ShippingTruck01Icon from "@hugeicons/core-free-icons/ShippingTruck01Icon";
import Radar03Icon from "@hugeicons/core-free-icons/Radar03Icon";
import ArrowLeftRightIcon from "@hugeicons/core-free-icons/ArrowLeftRightIcon";
import ReceiptIcon from "@hugeicons/core-free-icons/ReceiptIcon";
import ArchiveIcon from "@hugeicons/core-free-icons/ArchiveIcon";
import { ZebraIcon } from "@/components/icons/ZebraIcon";

/**
 * Adapter to render any HugeIcon seamlessly in Sidebars, Navbars, and Tabs.
 */
export function createHugeIcon(iconDef: any, defaultStroke = 1.8) {
  return function HugeIconAdapter({ className, size = 18, strokeWidth = defaultStroke, weight, ...props }: any) {
    return (
      <HugeiconsIcon
        icon={iconDef}
        size={size}
        strokeWidth={strokeWidth}
        className={className}
        {...props}
      />
    );
  };
}

export const Home = createHugeIcon(Home12Icon);
export const Chat = createHugeIcon(ChatIcon);
export const CheckmarkSquare02 = createHugeIcon(CheckmarkSquare02Icon);
export const Presentation01 = createHugeIcon(Presentation01Icon);
export const GitCompareArrows = createHugeIcon(GitCompareArrowsIcon);
export const Catalogue = createHugeIcon(CatalogueIcon);
export const DateTime = createHugeIcon(DateTimeIcon);
export const LicenseDraft = createHugeIcon(LicenseDraftIcon);
export const ShippingTruck = createHugeIcon(ShippingTruck01Icon);
export const Radar03 = createHugeIcon(Radar03Icon);
export const ArrowLeftRight = createHugeIcon(ArrowLeftRightIcon);
export const Receipt = createHugeIcon(ReceiptIcon);
export const Archive = createHugeIcon(ArchiveIcon);

export interface NavItemConfig {
  title: string;
  shortLabel?: string;
  url: string;
  icon: ComponentType<any>;
  group?: "main" | "stock" | "operaciones" | "analisis";
  action?: "open-chat";
  roles?: readonly ("admin" | "mod" | "branch")[];
  onlyUsername?: string;
  inSidebar?: boolean;
  inBottomNav?: boolean;
  comingSoon?: boolean;
}

/**
 * Single Source of Truth for App Navigation & Menu Icons.
 * Changing an icon or route here updates AppSidebar, BottomNavBar, and Tab headers.
 */
export const APP_NAVIGATION: NavItemConfig[] = [
  // Grupo 1: Principal
  {
    title: "Inicio",
    shortLabel: "Inicio",
    url: "/",
    icon: Home,
    group: "main",
    inSidebar: true,
    inBottomNav: true,
  },
  {
    title: "Mensajes",
    shortLabel: "Mensajes",
    url: "#mensajes",
    icon: Chat,
    group: "main",
    action: "open-chat",
    inSidebar: true,
  },

  // Grupo 2: Stock
  {
    title: "Inventarios Cíclicos",
    shortLabel: "Cíclico",
    url: "/inventario-ciclico",
    icon: GitCompareArrows,
    group: "stock",
    inSidebar: true,
    inBottomNav: true,
  },
  {
    title: "Stock",
    shortLabel: "Stock",
    url: "/stock/colector",
    icon: Catalogue,
    group: "stock",
    inSidebar: true,
    inBottomNav: true,
  },
  {
    title: "Control de Vencimiento",
    shortLabel: "Vencimiento",
    url: "/control-vencimiento",
    icon: DateTime,
    group: "stock",
    inSidebar: true,
  },
  {
    title: "Interfarmacias",
    shortLabel: "Interfarmacias",
    url: "/interfarmacias",
    icon: ShippingTruck,
    group: "stock",
    inSidebar: true,
  },
  {
    title: "Trazabilidad",
    shortLabel: "Trazabilidad",
    url: "/trazabilidad",
    icon: Radar03,
    group: "stock",
    inSidebar: true,
  },

  // Grupo 3: Gestión
  {
    title: "Tareas",
    shortLabel: "Tareas",
    url: "/tareas",
    icon: CheckmarkSquare02,
    group: "operaciones",
    inSidebar: true,
  },
  {
    title: "Solicitudes",
    shortLabel: "Solicitudes",
    url: "/solicitudes",
    icon: LicenseDraft,
    group: "operaciones",
    inSidebar: true,
  },
  {
    title: "Capacitación",
    shortLabel: "Capacitación",
    url: "/foro",
    icon: Presentation01,
    group: "operaciones",
    inSidebar: true,
  },

  // Grupo 4: Análisis
  {
    title: "Precios",
    shortLabel: "Precios",
    url: "/precios",
    icon: Receipt,
    group: "analisis",
    inSidebar: true,
  },
  {
    title: "Balance",
    shortLabel: "Balance",
    url: "/balance",
    icon: Archive,
    group: "analisis",
    inSidebar: true,
  },
  {
    title: "Movimientos",
    shortLabel: "Movimientos",
    url: "/movimientos",
    icon: ArrowLeftRight,
    group: "analisis",
    inSidebar: true,
  },
  {
    title: "Terminal Ventas (Live)",
    shortLabel: "Terminal",
    url: "/terminal-ventas",
    icon: Terminal,
    group: "analisis",
    onlyUsername: "gcoz",
    inSidebar: true,
  },
];

/** Items filtered for Desktop Sidebar */
export const SIDEBAR_MENU_ITEMS = APP_NAVIGATION.filter((item) => item.inSidebar !== false);

/** Items filtered for Mobile Bottom Nav */
export const BOTTOM_NAV_ITEMS = APP_NAVIGATION.filter((item) => item.inBottomNav === true);

/** Additional paths for Tab headers */
const EXTRA_TAB_CONFIG: Record<string, { title: string; icon: React.ReactNode }> = {
  "/stock": { title: "Stock", icon: <Catalogue size={16} /> },
  "/stock/colector": { title: "Stock", icon: <Catalogue size={16} /> },
  "/stock/recuento-movil": { title: "Recuento Móvil", icon: <ZebraIcon className="w-4 h-4" /> },
  "/stock/control-vencimiento": { title: "Control de Vencimiento", icon: <DateTime size={16} /> },
  "/colector": { title: "Colector Zebra", icon: <ZebraIcon className="w-4 h-4" /> },
  "/configuracion": { title: "Configuración", icon: <Settings size={16} /> },
  "/admin/auditoria": { title: "Auditoría", icon: <ShieldCheck size={16} /> },
  "/admin/usuarios": { title: "Usuarios", icon: <Users size={16} /> },
  "/admin/sucursales": { title: "Sucursales", icon: <Building size={16} /> },
  "/foro": { title: "Capacitación", icon: <Presentation01 size={16} /> },
  "/foro/admin/edit": { title: "Editor de Recursos", icon: <FileText size={16} /> },
};

/** Unified TAB_CONFIG */
export const TAB_CONFIG: Record<string, { title: string; icon: React.ReactNode }> = {
  ...Object.fromEntries(
    APP_NAVIGATION.map((item) => {
      const IconComponent = item.icon;
      return [item.url, { title: item.title, icon: <IconComponent size={16} className="w-4 h-4" /> }];
    })
  ),
  ...EXTRA_TAB_CONFIG,
};

export const getTabMetaForPath = (path: string = "") => {
  if (!path) return { title: "Página", icon: <FileText size={16} /> };
  if (TAB_CONFIG[path]) return TAB_CONFIG[path];

  if (path.startsWith("/inventario-ciclico/")) {
    const rawId = path.replace("/inventario-ciclico/", "").split("?")[0].split("#")[0];
    const title = rawId ? decodeURIComponent(rawId) : "Detalle de Inventario";
    return { title, icon: <GitCompareArrows size={16} className="w-4 h-4" /> };
  }


  if (path.startsWith("/foro/")) {
    if (path.includes("/admin/edit/")) {
      return { title: "Editar Recurso", icon: <FileText size={16} /> };
    }
    return { title: "Publicación", icon: <FileText size={16} /> };
  }

  return {
    title: "Página",
    icon: <FileText size={16} />,
  };
};
