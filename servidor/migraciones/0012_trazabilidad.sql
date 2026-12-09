-- Migracion 0012: Trazabilidad ANMAT por sucursal (snapshot leido desde Plex por MiPlus Desktop)
-- 100% idempotente. Mismo patron que Interfarmacias (0009/0010/0011):
--   Desktop (Tauri) lee MySQL de cada sucursal -> RPC SECURITY DEFINER -> Web lee con RLS.
-- 1. Tablas snapshot: trazables_skus, trazables_series, trazables_sync_sucursal.
-- 2. RLS de lectura: admin/mod ven todo; rol 'branch' solo su sucursal (nombre normalizado).
-- 3. RPC public.sincronizar_trazables_lote(p_sucursal_ids, p_skus, p_series, p_errores).
--    Semantica por lotes: la llamada que trae `p_sucursal_ids = [id]` borra el snapshot previo de esa
--    sucursal y marca `ultimo_ok`; las siguientes (`p_sucursal_ids = []`) solo agregan filas (upsert).

-- ============================================================================
-- 1. Tablas
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.trazables_skus (
    sucursal_id INTEGER NOT NULL,
    sucursal_sigla TEXT NOT NULL DEFAULT '',
    sucursal_nombre TEXT NOT NULL DEFAULT '',
    id_producto BIGINT NOT NULL,
    troquel TEXT NOT NULL DEFAULT '',
    ean TEXT NOT NULL DEFAULT '',
    descripcion TEXT NOT NULL DEFAULT '',
    laboratorio TEXT NOT NULL DEFAULT '',
    rubro TEXT NOT NULL DEFAULT '',
    pvp NUMERIC(14, 2) NOT NULL DEFAULT 0,
    costo NUMERIC(14, 2) NOT NULL DEFAULT 0,
    stock_plex NUMERIC(12, 2) NOT NULL DEFAULT 0,
    series_habilitadas BIGINT NOT NULL DEFAULT 0,
    series_inhabilitadas BIGINT NOT NULL DEFAULT 0,
    series_pendientes BIGINT NOT NULL DEFAULT 0,
    series_dispensadas BIGINT NOT NULL DEFAULT 0,
    total_series_historico BIGINT NOT NULL DEFAULT 0,
    diferencia NUMERIC(14, 2) GENERATED ALWAYS AS (stock_plex - series_habilitadas) STORED,
    sincronizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (sucursal_id, id_producto)
);

CREATE TABLE IF NOT EXISTS public.trazables_series (
    sucursal_id INTEGER NOT NULL,
    id_producto BIGINT NOT NULL,
    serie TEXT NOT NULL,
    lote TEXT NOT NULL DEFAULT '',
    vencimiento DATE,
    estado TEXT NOT NULL DEFAULT '',
    gtin TEXT NOT NULL DEFAULT '',
    proveedor TEXT NOT NULL DEFAULT 'S/D',
    cuit_proveedor TEXT NOT NULL DEFAULT '-',
    factura TEXT NOT NULL DEFAULT '-',
    remito TEXT NOT NULL DEFAULT '-',
    fecha_recepcion DATE,
    sincronizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (sucursal_id, id_producto, serie)
);

CREATE TABLE IF NOT EXISTS public.trazables_sync_sucursal (
    sucursal_id INTEGER PRIMARY KEY,
    sucursal_nombre TEXT NOT NULL DEFAULT '',
    ultimo_ok TIMESTAMPTZ,
    ultimo_error TEXT,
    ultimo_intento TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 2. Indices
-- ============================================================================

-- RLS por sucursal normalizada (rol branch) => Bitmap Index Scan en vez de Seq Scan
CREATE INDEX IF NOT EXISTS idx_trazables_skus_sucursal_norm
    ON public.trazables_skus (public.normalizar_sucursal_interfarmacia(sucursal_nombre));

CREATE INDEX IF NOT EXISTS idx_trazables_sync_sucursal_norm
    ON public.trazables_sync_sucursal (public.normalizar_sucursal_interfarmacia(sucursal_nombre));

-- Filtros de la grilla: descuadres stock vs series habilitadas y laboratorio
CREATE INDEX IF NOT EXISTS idx_trazables_skus_descuadre
    ON public.trazables_skus (sucursal_id, id_producto)
    WHERE diferencia <> 0;

CREATE INDEX IF NOT EXISTS idx_trazables_skus_laboratorio
    ON public.trazables_skus (laboratorio);

-- Series proximas a vencer
CREATE INDEX IF NOT EXISTS idx_trazables_series_vencimiento
    ON public.trazables_series (vencimiento)
    WHERE vencimiento IS NOT NULL;

-- ============================================================================
-- 3. RLS (solo lectura para clientes; escritura exclusiva via RPC SECURITY DEFINER)
-- ============================================================================

ALTER TABLE public.trazables_skus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trazables_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trazables_sync_sucursal ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.trazables_skus FROM PUBLIC, anon;
REVOKE ALL ON public.trazables_series FROM PUBLIC, anon;
REVOKE ALL ON public.trazables_sync_sucursal FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.trazables_skus FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.trazables_series FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.trazables_sync_sucursal FROM authenticated;
GRANT SELECT ON public.trazables_skus TO authenticated;
GRANT SELECT ON public.trazables_series TO authenticated;
GRANT SELECT ON public.trazables_sync_sucursal TO authenticated;

DROP POLICY IF EXISTS rls_trazables_skus_lectura ON public.trazables_skus;
CREATE POLICY rls_trazables_skus_lectura ON public.trazables_skus
    FOR SELECT TO authenticated
    USING (
        (SELECT public.es_auditor_interfarmacia())
        OR public.normalizar_sucursal_interfarmacia(sucursal_nombre) = (SELECT public.sucursal_normalizada_actual())
    );

DROP POLICY IF EXISTS rls_trazables_sync_sucursal_lectura ON public.trazables_sync_sucursal;
CREATE POLICY rls_trazables_sync_sucursal_lectura ON public.trazables_sync_sucursal
    FOR SELECT TO authenticated
    USING (
        (SELECT public.es_auditor_interfarmacia())
        OR public.normalizar_sucursal_interfarmacia(sucursal_nombre) = (SELECT public.sucursal_normalizada_actual())
    );

-- Series no guardan nombre: se resuelve la sucursal_id del usuario una sola vez (InitPlan) via sync_sucursal
DROP POLICY IF EXISTS rls_trazables_series_lectura ON public.trazables_series;
CREATE POLICY rls_trazables_series_lectura ON public.trazables_series
    FOR SELECT TO authenticated
    USING (
        (SELECT public.es_auditor_interfarmacia())
        OR sucursal_id IN (
            SELECT ss.sucursal_id
            FROM public.trazables_sync_sucursal ss
            WHERE public.normalizar_sucursal_interfarmacia(ss.sucursal_nombre) = (SELECT public.sucursal_normalizada_actual())
        )
    );

-- ============================================================================
-- 4. RPC de sincronizacion por lotes
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sincronizar_trazables_lote(
    p_sucursal_ids INTEGER[] DEFAULT '{}'::INTEGER[],
    p_skus JSONB DEFAULT '[]'::jsonb,
    p_series JSONB DEFAULT '[]'::jsonb,
    p_errores JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ids INTEGER[] := coalesce(p_sucursal_ids, '{}'::INTEGER[]);
    v_skus_borrados INTEGER := 0;
    v_series_borradas INTEGER := 0;
    v_skus_count INTEGER := 0;
    v_series_count INTEGER := 0;
    v_errores_count INTEGER := 0;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles pr
        WHERE pr.id = (SELECT auth.uid())
          AND pr.active = TRUE
          AND pr.role IN ('admin', 'mod')
    ) THEN
        RAISE EXCEPTION 'Permiso denegado: solo admin o mod pueden sincronizar trazabilidad.'
            USING ERRCODE = '42501';
    END IF;

    -- 1. Sucursales OK de esta llamada: vaciar snapshot previo
    IF cardinality(v_ids) > 0 THEN
        DELETE FROM public.trazables_series WHERE sucursal_id = ANY(v_ids);
        GET DIAGNOSTICS v_series_borradas = ROW_COUNT;
        DELETE FROM public.trazables_skus WHERE sucursal_id = ANY(v_ids);
        GET DIAGNOSTICS v_skus_borrados = ROW_COUNT;
    END IF;

    -- 2. SKUs (upsert para tolerar reintentos de un mismo lote)
    IF p_skus IS NOT NULL AND jsonb_typeof(p_skus) = 'array' AND jsonb_array_length(p_skus) > 0 THEN
        INSERT INTO public.trazables_skus (
            sucursal_id, sucursal_sigla, sucursal_nombre, id_producto, troquel, ean, descripcion,
            laboratorio, rubro, pvp, costo, stock_plex, series_habilitadas, series_inhabilitadas,
            series_pendientes, series_dispensadas, total_series_historico, sincronizado_en
        )
        SELECT DISTINCT ON (x.sucursal_id, x.id_producto)
            x.sucursal_id,
            coalesce(x.sucursal_sigla, ''),
            coalesce(x.sucursal_nombre, ''),
            x.id_producto,
            coalesce(x.troquel, ''),
            coalesce(x.ean, ''),
            coalesce(x.descripcion, ''),
            coalesce(x.laboratorio, ''),
            coalesce(x.rubro, ''),
            coalesce(x.pvp, 0),
            coalesce(x.costo, 0),
            coalesce(x.stock_plex, 0),
            coalesce(x.series_habilitadas, 0),
            coalesce(x.series_inhabilitadas, 0),
            coalesce(x.series_pendientes, 0),
            coalesce(x.series_dispensadas, 0),
            coalesce(x.total_series_historico, 0),
            NOW()
        FROM jsonb_to_recordset(p_skus) AS x(
            sucursal_id INTEGER,
            sucursal_sigla TEXT,
            sucursal_nombre TEXT,
            id_producto BIGINT,
            troquel TEXT,
            ean TEXT,
            descripcion TEXT,
            laboratorio TEXT,
            rubro TEXT,
            pvp NUMERIC(14, 2),
            costo NUMERIC(14, 2),
            stock_plex NUMERIC(12, 2),
            series_habilitadas BIGINT,
            series_inhabilitadas BIGINT,
            series_pendientes BIGINT,
            series_dispensadas BIGINT,
            total_series_historico BIGINT
        )
        WHERE x.sucursal_id IS NOT NULL AND x.id_producto IS NOT NULL
        ON CONFLICT (sucursal_id, id_producto) DO UPDATE SET
            sucursal_sigla = EXCLUDED.sucursal_sigla,
            sucursal_nombre = EXCLUDED.sucursal_nombre,
            troquel = EXCLUDED.troquel,
            ean = EXCLUDED.ean,
            descripcion = EXCLUDED.descripcion,
            laboratorio = EXCLUDED.laboratorio,
            rubro = EXCLUDED.rubro,
            pvp = EXCLUDED.pvp,
            costo = EXCLUDED.costo,
            stock_plex = EXCLUDED.stock_plex,
            series_habilitadas = EXCLUDED.series_habilitadas,
            series_inhabilitadas = EXCLUDED.series_inhabilitadas,
            series_pendientes = EXCLUDED.series_pendientes,
            series_dispensadas = EXCLUDED.series_dispensadas,
            total_series_historico = EXCLUDED.total_series_historico,
            sincronizado_en = EXCLUDED.sincronizado_en;

        GET DIAGNOSTICS v_skus_count = ROW_COUNT;
    END IF;

    -- 3. Series habilitadas
    IF p_series IS NOT NULL AND jsonb_typeof(p_series) = 'array' AND jsonb_array_length(p_series) > 0 THEN
        INSERT INTO public.trazables_series (
            sucursal_id, id_producto, serie, lote, vencimiento, estado, gtin,
            proveedor, cuit_proveedor, factura, remito, fecha_recepcion, sincronizado_en
        )
        SELECT DISTINCT ON (x.sucursal_id, x.id_producto, x.serie)
            x.sucursal_id,
            x.id_producto,
            x.serie,
            coalesce(x.lote, ''),
            x.vencimiento,
            coalesce(x.estado, ''),
            coalesce(x.gtin, ''),
            coalesce(NULLIF(x.proveedor, ''), 'S/D'),
            coalesce(NULLIF(x.cuit_proveedor, ''), '-'),
            coalesce(NULLIF(x.factura, ''), '-'),
            coalesce(NULLIF(x.remito, ''), '-'),
            x.fecha_recepcion,
            NOW()
        FROM jsonb_to_recordset(p_series) AS x(
            sucursal_id INTEGER,
            id_producto BIGINT,
            serie TEXT,
            lote TEXT,
            vencimiento DATE,
            estado TEXT,
            gtin TEXT,
            proveedor TEXT,
            cuit_proveedor TEXT,
            factura TEXT,
            remito TEXT,
            fecha_recepcion DATE
        )
        WHERE x.sucursal_id IS NOT NULL AND x.id_producto IS NOT NULL AND coalesce(x.serie, '') <> ''
        ON CONFLICT (sucursal_id, id_producto, serie) DO UPDATE SET
            lote = EXCLUDED.lote,
            vencimiento = EXCLUDED.vencimiento,
            estado = EXCLUDED.estado,
            gtin = EXCLUDED.gtin,
            proveedor = EXCLUDED.proveedor,
            cuit_proveedor = EXCLUDED.cuit_proveedor,
            factura = EXCLUDED.factura,
            remito = EXCLUDED.remito,
            fecha_recepcion = EXCLUDED.fecha_recepcion,
            sincronizado_en = EXCLUDED.sincronizado_en;

        GET DIAGNOSTICS v_series_count = ROW_COUNT;
    END IF;

    -- 4. Estado de sync de sucursales OK (nombre Plex tomado de los SKUs de este lote si vienen)
    IF cardinality(v_ids) > 0 THEN
        INSERT INTO public.trazables_sync_sucursal (sucursal_id, sucursal_nombre, ultimo_ok, ultimo_error, ultimo_intento)
        SELECT
            ids.sucursal_id,
            coalesce(
                (SELECT NULLIF(s->>'sucursal_nombre', '')
                 FROM jsonb_array_elements(coalesce(p_skus, '[]'::jsonb)) s
                 WHERE (s->>'sucursal_id')::INTEGER = ids.sucursal_id
                 LIMIT 1),
                (SELECT NULLIF(t.sucursal_nombre, '')
                 FROM public.trazables_sync_sucursal t
                 WHERE t.sucursal_id = ids.sucursal_id),
                'Sucursal ' || ids.sucursal_id
            ),
            NOW(),
            NULL,
            NOW()
        FROM (SELECT DISTINCT unnest(v_ids) AS sucursal_id) ids
        ON CONFLICT (sucursal_id) DO UPDATE SET
            sucursal_nombre = EXCLUDED.sucursal_nombre,
            ultimo_ok = EXCLUDED.ultimo_ok,
            ultimo_error = NULL,
            ultimo_intento = EXCLUDED.ultimo_intento;
    END IF;

    -- 5. Sucursales con error: se conserva su ultimo snapshot y nombre Plex previo
    IF p_errores IS NOT NULL AND jsonb_typeof(p_errores) = 'array' AND jsonb_array_length(p_errores) > 0 THEN
        INSERT INTO public.trazables_sync_sucursal (sucursal_id, sucursal_nombre, ultimo_error, ultimo_intento)
        SELECT DISTINCT ON (e.sucursal_id)
            e.sucursal_id,
            coalesce(e.sucursal_nombre, ''),
            coalesce(NULLIF(e.error, ''), 'Error desconocido'),
            NOW()
        FROM jsonb_to_recordset(p_errores) AS e(
            sucursal_id INTEGER,
            sucursal_nombre TEXT,
            error TEXT
        )
        WHERE e.sucursal_id IS NOT NULL
        ON CONFLICT (sucursal_id) DO UPDATE SET
            sucursal_nombre = CASE
                WHEN public.trazables_sync_sucursal.sucursal_nombre = '' THEN EXCLUDED.sucursal_nombre
                ELSE public.trazables_sync_sucursal.sucursal_nombre
            END,
            ultimo_error = EXCLUDED.ultimo_error,
            ultimo_intento = EXCLUDED.ultimo_intento;

        GET DIAGNOSTICS v_errores_count = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object(
        'skus_borrados', v_skus_borrados,
        'series_borradas', v_series_borradas,
        'skus_upsert', v_skus_count,
        'series_upsert', v_series_count,
        'errores_registrados', v_errores_count
    );
END;
$$;

REVOKE ALL ON FUNCTION public.sincronizar_trazables_lote(INTEGER[], JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sincronizar_trazables_lote(INTEGER[], JSONB, JSONB, JSONB) TO authenticated;
