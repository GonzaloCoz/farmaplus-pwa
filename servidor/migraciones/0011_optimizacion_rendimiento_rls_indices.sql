-- Migracion 0011: Optimizacion de rendimiento RLS, RPC de resumen Interfarmacias e indices operativos
-- 100% idempotente y compatible con PostgreSQL de Supabase.
-- 1. Optimiza RLS de interfarmacias_envios e interfarmacias_lineas cacheando rol y sucursal del usuario
--    mediante funciones STABLE invocadas como InitPlan `(SELECT ...)` + indices funcionales y parciales.
-- 2. Agrega RPC `public.get_interfarmacias_status_summary(p_desde TIMESTAMPTZ DEFAULT NULL, p_sucursal TEXT DEFAULT NULL)`
--    SECURITY INVOKER para reemplazar descargas paginadas de hasta 10.000 filas en el Dashboard.
-- 3. Agrega indices compuestos y parciales faltantes en tablas calientes de produccion y del esquema base.
-- 4. Envuelve `auth.uid()` como `(SELECT auth.uid())` en funciones RLS del esquema base si existen.

-- ============================================================================
-- 1. Optimizacion RLS e indices en Interfarmacias (migraciones 0009 y 0010)
-- ============================================================================

-- Garantizar uso de `(SELECT auth.uid())` en auditoria de interfarmacias (InitPlan)
CREATE OR REPLACE FUNCTION public.es_auditor_interfarmacia()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles pr
        WHERE pr.id = (SELECT auth.uid())
          AND pr.active = TRUE
          AND pr.role IN ('admin', 'mod')
    );
$$;

-- Resuelve una sola vez por sentencia la sucursal normalizada del usuario con rol 'branch'
CREATE OR REPLACE FUNCTION public.sucursal_normalizada_actual()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT NULLIF(public.normalizar_sucursal_interfarmacia(br.name), '')
    FROM public.profiles pr
    JOIN public.branches br ON br.id = pr.branch_id
    WHERE pr.id = (SELECT auth.uid())
      AND pr.active = TRUE
      AND pr.role = 'branch'
      AND br.name IS NOT NULL
    LIMIT 1;
$$;

-- Conserva compatibilidad hacia atras delegando en las funciones cacheadas por InitPlan
CREATE OR REPLACE FUNCTION public.puede_ver_envio_interfarmacia(p_origen TEXT, p_destino TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT (SELECT public.es_auditor_interfarmacia())
        OR (SELECT public.sucursal_normalizada_actual()) IN (
            public.normalizar_sucursal_interfarmacia(p_origen),
            public.normalizar_sucursal_interfarmacia(p_destino)
        );
$$;

REVOKE ALL ON FUNCTION public.es_auditor_interfarmacia() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sucursal_normalizada_actual() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.puede_ver_envio_interfarmacia(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.es_auditor_interfarmacia() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sucursal_normalizada_actual() TO authenticated;
GRANT EXECUTE ON FUNCTION public.puede_ver_envio_interfarmacia(TEXT, TEXT) TO authenticated;

-- Indices funcionales para que RLS por sucursal normalizada use Bitmap Index Scan en vez de Seq Scan
CREATE INDEX IF NOT EXISTS idx_interfarmacias_envios_origen_norm
    ON public.interfarmacias_envios (
        public.normalizar_sucursal_interfarmacia(suc_origen_nombre),
        fecha_envio DESC
    );

CREATE INDEX IF NOT EXISTS idx_interfarmacias_envios_destino_norm
    ON public.interfarmacias_envios (
        public.normalizar_sucursal_interfarmacia(suc_destino_nombre),
        fecha_envio DESC
    );

-- Indice parcial para envios vivos (Abierto / En transito) y reconciliacion de sincronizacion
CREATE INDEX IF NOT EXISTS idx_interfarmacias_envios_activos_parcial
    ON public.interfarmacias_envios (fecha_envio DESC)
    WHERE estado IN ('Abierto', 'En tránsito');

-- Indice parcial para lectura de IDs auditados por ventana temporal
CREATE INDEX IF NOT EXISTS idx_interfarmacias_envios_auditado_fecha
    ON public.interfarmacias_envios (fecha_envio DESC)
    WHERE auditado = TRUE;

-- Indices complementarios en lineas de interfarmacias
CREATE INDEX IF NOT EXISTS idx_interfarmacias_lineas_producto
    ON public.interfarmacias_lineas (id_producto);

CREATE INDEX IF NOT EXISTS idx_interfarmacias_lineas_laboratorio
    ON public.interfarmacias_lineas (laboratorio)
    WHERE laboratorio <> '';

-- Politicas RLS optimizadas con InitPlan `(SELECT ...)` (evita JOIN + 3 regex por fila)
DROP POLICY IF EXISTS rls_interfarmacias_envios_lectura ON public.interfarmacias_envios;
CREATE POLICY rls_interfarmacias_envios_lectura ON public.interfarmacias_envios
    FOR SELECT TO authenticated
    USING (
        (SELECT public.es_auditor_interfarmacia())
        OR public.normalizar_sucursal_interfarmacia(suc_origen_nombre) = (SELECT public.sucursal_normalizada_actual())
        OR public.normalizar_sucursal_interfarmacia(suc_destino_nombre) = (SELECT public.sucursal_normalizada_actual())
    );

DROP POLICY IF EXISTS rls_interfarmacias_envios_auditoria ON public.interfarmacias_envios;
CREATE POLICY rls_interfarmacias_envios_auditoria ON public.interfarmacias_envios
    FOR UPDATE TO authenticated
    USING ((SELECT public.es_auditor_interfarmacia()))
    WITH CHECK ((SELECT public.es_auditor_interfarmacia()));

-- En lineas, admin/mod cortocircuita sin EXISTS por fila; sucursales validan por PK delegando en RLS de envios
DROP POLICY IF EXISTS rls_interfarmacias_lineas_lectura ON public.interfarmacias_lineas;
CREATE POLICY rls_interfarmacias_lineas_lectura ON public.interfarmacias_lineas
    FOR SELECT TO authenticated
    USING (
        (SELECT public.es_auditor_interfarmacia())
        OR EXISTS (
            SELECT 1
            FROM public.interfarmacias_envios e
            WHERE e.id_envio_global = interfarmacias_lineas.id_envio_global
        )
    );

-- ============================================================================
-- 2. RPC agregado de resumen de estados para el Dashboard de Interfarmacias
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_interfarmacias_status_summary(TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION public.get_interfarmacias_status_summary(
    p_desde TIMESTAMPTZ DEFAULT NULL,
    p_sucursal TEXT DEFAULT NULL
)
RETURNS TABLE (
    estado TEXT,
    total BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT
        resumen.estado,
        COUNT(*)::BIGINT AS total
    FROM (
        SELECT
            CASE WHEN e.auditado THEN 'Auditado' ELSE e.estado END AS estado
        FROM public.interfarmacias_envios e
        WHERE (
            p_desde IS NULL
            OR e.fecha_envio >= p_desde
            OR e.estado IN ('Abierto', 'En tránsito')
        )
          AND (
              (SELECT NULLIF(public.normalizar_sucursal_interfarmacia(p_sucursal), '')) IS NULL
              OR (SELECT public.normalizar_sucursal_interfarmacia(p_sucursal)) = 'casa central'
              OR public.normalizar_sucursal_interfarmacia(e.suc_origen_nombre) = (SELECT public.normalizar_sucursal_interfarmacia(p_sucursal))
              OR public.normalizar_sucursal_interfarmacia(e.suc_destino_nombre) = (SELECT public.normalizar_sucursal_interfarmacia(p_sucursal))
          )
    ) AS resumen
    GROUP BY resumen.estado
    ORDER BY total DESC, resumen.estado ASC;
$$;

REVOKE ALL ON FUNCTION public.get_interfarmacias_status_summary(TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_interfarmacias_status_summary(TIMESTAMPTZ, TEXT) TO authenticated;

-- ============================================================================
-- 3. Indices faltantes en tablas calientes de produccion y mensajeria
-- ============================================================================

DO $mig$
BEGIN
    -- profiles: indice FK en branch_id usado por joins de RLS y filtros por sucursal
    IF to_regclass('public.profiles') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_profiles_branch_id ON public.profiles (branch_id) WHERE branch_id IS NOT NULL';
    END IF;

    -- notifications: lectura inicial (user_id, created_at DESC) + conteo de no leidas
    IF to_regclass('public.notifications') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications (user_id, created_at DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications (user_id, created_at DESC) WHERE is_read = FALSE';
    END IF;

    -- requests: bajas aprobadas/pendientes por tipo y sucursal + listado ordenado por fecha
    IF to_regclass('public.requests') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_requests_status_type_branch ON public.requests (status, type, branch_name)';
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'requests' AND column_name = 'requested_at'
        ) THEN
            EXECUTE 'CREATE INDEX IF NOT EXISTS idx_requests_branch_requested_at ON public.requests (branch_name, requested_at DESC)';
            EXECUTE 'CREATE INDEX IF NOT EXISTS idx_requests_requested_at ON public.requests (requested_at DESC)';
        END IF;
    END IF;

    -- inventory_adjustments: tendencias historicas por sucursal + monitor global por fecha
    IF to_regclass('public.inventory_adjustments') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_inventory_adjustments_branch_created ON public.inventory_adjustments (branch_name, created_at DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_inventory_adjustments_created_at ON public.inventory_adjustments (created_at DESC)';
    END IF;

    -- branch_laboratories: consultas por sucursal/lab/rubro, estado, ronda y actividad reciente
    IF to_regclass('public.branch_laboratories') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_branch_laboratories_branch_lab_cat ON public.branch_laboratories (branch_name, laboratory, category)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_branch_laboratories_branch_status ON public.branch_laboratories (branch_name, status)';

        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'branch_laboratories' AND column_name = 'round'
        ) THEN
            EXECUTE 'CREATE INDEX IF NOT EXISTS idx_branch_laboratories_branch_round ON public.branch_laboratories (branch_name, round)';

            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'branch_laboratories' AND column_name = 'last_updated'
            ) THEN
                EXECUTE 'CREATE INDEX IF NOT EXISTS idx_branch_laboratories_round_updated ON public.branch_laboratories (round, last_updated DESC)';
            END IF;
        END IF;
    END IF;

    -- mensajes_directos: indice parcial covering para contarMensajesNoLeidos sin visitar heap
    IF to_regclass('public.mensajes_directos') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_mensajes_directos_conv_no_leidos_remitente ON public.mensajes_directos (conversacion_id, remitente_id, creado_en DESC) WHERE estado < 3';
    END IF;

    -- mensajes_grupo: indice covering para conteo de no leidos por grupo
    IF to_regclass('public.mensajes_grupo') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_mensajes_grupo_grupo_fecha_remitente ON public.mensajes_grupo (grupo_id, creado_en DESC) INCLUDE (remitente_id)';
    END IF;
END;
$mig$;

-- ============================================================================
-- 4. Indices faltantes y cacheo InitPlan `(SELECT auth.uid())` en esquema base 0001
-- ============================================================================

DO $mig$
BEGIN
    IF to_regclass('public.operadores') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_operadores_sucursal_origen ON public.operadores (sucursal_origen)';

        EXECUTE $fn$
            CREATE OR REPLACE FUNCTION public.operador_actual_rol()
            RETURNS TEXT
            LANGUAGE sql
            STABLE
            SECURITY DEFINER
            SET search_path = public, pg_temp
            AS $body$
                SELECT o.rol
                FROM public.operadores o
                WHERE o.id = (SELECT auth.uid())
                  AND o.activo = TRUE
                LIMIT 1;
            $body$;
        $fn$;

        IF to_regclass('public.operadores_sucursales') IS NOT NULL THEN
            EXECUTE $fn$
                CREATE OR REPLACE FUNCTION public.operador_tiene_acceso_sucursal(p_sucursal_id SMALLINT)
                RETURNS BOOLEAN
                LANGUAGE sql
                STABLE
                SECURITY DEFINER
                SET search_path = public, pg_temp
                AS $body$
                    SELECT EXISTS (
                        SELECT 1
                        FROM public.operadores o
                        WHERE o.id = (SELECT auth.uid())
                          AND o.activo = TRUE
                          AND (
                              o.rol = 'administrador'
                              OR (o.rol IN ('sucursal', 'colector') AND o.sucursal_origen = p_sucursal_id)
                              OR (
                                  o.rol = 'zonal'
                                  AND EXISTS (
                                      SELECT 1
                                      FROM public.operadores_sucursales os
                                      WHERE os.operador_id = o.id
                                        AND os.sucursal_id = p_sucursal_id
                                  )
                              )
                          )
                    );
                $body$;
            $fn$;
        END IF;
    END IF;

    IF to_regclass('public.conteos_ciclicos') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_conteos_ciclicos_sucursal_estado ON public.conteos_ciclicos (sucursal_id, estado)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_conteos_ciclicos_sucursal_ronda ON public.conteos_ciclicos (sucursal_id, ronda)';
    END IF;

    IF to_regclass('public.renglones_ciclicos') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_renglones_ciclicos_conteo_estado ON public.renglones_ciclicos (conteo_id, estado)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_renglones_ciclicos_sucursal_estado ON public.renglones_ciclicos (sucursal_id, estado)';
    END IF;

    IF to_regclass('public.solicitudes_baja_laboratorio') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_solicitudes_baja_lab_sucursal_estado ON public.solicitudes_baja_laboratorio (sucursal_id, estado, creado_en DESC)';
    END IF;

    IF to_regclass('public.sesiones_colector') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_sesiones_colector_sucursal_estado ON public.sesiones_colector (sucursal_id, estado, creado_en DESC)';
    END IF;

    IF to_regclass('public.repartos_recuento') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_repartos_recuento_sesion_operador ON public.repartos_recuento (sesion_id, operador_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_repartos_recuento_sucursal_estado ON public.repartos_recuento (sucursal_id, estado)';
    END IF;

    IF to_regclass('public.pases_vencimientos') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pases_vencimientos_origen_fecha ON public.pases_vencimientos (sucursal_origen, creado_en DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pases_vencimientos_destino_fecha ON public.pases_vencimientos (sucursal_destino, creado_en DESC)';
    END IF;
END;
$mig$;
