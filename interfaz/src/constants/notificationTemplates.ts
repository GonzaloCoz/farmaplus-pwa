export interface NotificationSegment {
  text: string;
  highlight?: boolean;
}

export interface NotificationTemplate {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  category: string;
  /** Sector de MiPlus del cual proviene la notificación (ej. "Inventario Cíclico") */
  sector: string;
  /** Oración en una sola línea con partes destacadas (usuario/sistema y entidad clave) */
  segments: NotificationSegment[];
  /** Fallback plano para compatibilidad con tabla Supabase actual */
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
  sender?: {
    name: string;
    avatarUrl?: string;
    initials?: string;
  };
  metadata?: Record<string, unknown>;
}

export const SECTOR_BY_CATEGORY: Record<string, string> = {
  INVENTARIO: "Inventario Cíclico",
  VENCIMIENTO: "Control de Vencimientos",
  CALENDARIO: "Calendario",
  SYSTEM: "Sistema",
  ALERTA: "Alertas",
  ANUNCIO: "Comunicados",
  ENVIADO: "Comunicados",
};
