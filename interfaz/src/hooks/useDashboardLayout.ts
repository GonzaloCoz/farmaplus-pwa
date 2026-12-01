import React from 'react';
import type { Widget } from '@/types/dashboard';
import { Calendar, Calendar as CalendarClock, Building01 as Building2, RefreshCw01 as History, PieChart01 as PieChart, Truck01 as Truck } from '@untitledui/icons';

const DEFAULT_WIDGETS: Widget[] = [
    {
        id: 'countdown',
        type: 'countdown',
        title: 'Contador de Días',
        description: 'Días restantes para finalizar conteo cíclico',
        icon: Calendar,
        visible: true,
        order: 0,
        size: 'small',
        span: 1,
        row: 'top'
    },
    {
        id: 'metrics-carousel',
        type: 'metrics-carousel',
        title: 'Sobrantes de Inventario',
        description: 'Evolución mensual de diferencias positivas',
        icon: History,
        visible: true,
        order: 1,
        size: 'small',
        span: 1,
        row: 'top',
        mandatory: true
    },
    {
        id: 'trends-chart',
        type: 'trends-chart',
        title: 'Faltantes de Inventario',
        description: 'Evolución mensual de diferencias negativas',
        icon: History,
        visible: true,
        order: 2,
        size: 'small',
        span: 1,
        row: 'top',
        mandatory: true
    },
    {
        id: 'interfarmacias-pie',
        type: 'interfarmacias-pie',
        title: 'Interfarmacias',
        description: 'Estados de envíos entre sucursales',
        icon: Truck,
        visible: true,
        order: 3,
        size: 'small',
        span: 1,
        row: 'top'
    },
    {
        id: 'lab-progress',
        type: 'lab-progress',
        title: 'Avance de Laboratorios',
        description: 'Embudo de avance del ciclo activo',
        icon: PieChart,
        visible: true,
        order: 4,
        size: 'large',
        span: 1,
        row: 'middle'
    },
    {
        id: 'upcoming-inventories',
        type: 'upcoming-inventories',
        title: 'Próximos Inventarios',
        description: 'Inventarios programados',
        icon: CalendarClock,
        visible: true,
        order: 5,
        size: 'large',
        span: 1,
        row: 'middle'
    },
    {
        id: 'branch-monitor',
        type: 'branch-monitor',
        title: 'Monitor de Sucursales',
        description: 'Tabla de control y seguimiento de productos de colector',
        icon: Building2,
        visible: true,
        order: 6,
        size: 'full',
        span: 2,
        row: 'bottom'
    }
];

export function useDashboardLayout(_userId?: string) {
    return {
        visibleWidgets: DEFAULT_WIDGETS,
    };
}
