-- Migracion 0010: Sincronizacion nativa de Interfarmacias desde MiPlus (sin script Python)
-- 1. Agrega estado 'Abierto' (F10 sin F12) al CHECK de interfarmacias_envios.
-- 2. Mejora normalizar_sucursal_interfarmacia para limpiar prefijos NVA - y CBA -.
-- 3. Crea RPC SECURITY DEFINER public.sincronizar_interfarmacias_lote para que admin/mod
--    puedan persistir lotes leidos desde Plex hacia Supabase sin exponer service_role.

ALTER TABLE public.interfarmacias_envios
    DROP CONSTRAINT IF EXISTS interfarmacias_envios_estado_check;

ALTER TABLE public.interfarmacias_envios
    ADD CONSTRAINT interfarmacias_envios_estado_check
    CHECK (estado IN ('Abierto', 'En tránsito', 'Recibido', 'Con diferencia', 'Auditado', 'Anulado'));

CREATE OR REPLACE FUNCTION public.normalizar_sucursal_interfarmacia(p_texto TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT regexp_replace(
        lower(
            translate(
                coalesce(trim(p_texto), ''),
                'ÁÉÍÓÚÜÑáéíóúüñ',
                'AEIOUUNaeiouun'
            )
        ),
        '^(nva\s*-\s*|cba\s*-\s*|bs\s+as\s*-\s*|farmaplus\s+|farmacia\s+|sucursal\s+|suc\.?\s*)',
        ''
    );
$$;

CREATE OR REPLACE FUNCTION public.sincronizar_interfarmacias_lote(
    p_envios JSONB DEFAULT '[]'::jsonb,
    p_lineas JSONB DEFAULT '[]'::jsonb,
    p_abiertos_activos BIGINT[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_envios_count INTEGER := 0;
    v_lineas_count INTEGER := 0;
    v_abiertos_purgados INTEGER := 0;
BEGIN
    IF NOT public.es_auditor_interfarmacia() THEN
        RAISE EXCEPTION 'Permiso denegado: solo admin o mod pueden sincronizar interfarmacias.'
            USING ERRCODE = '42501';
    END IF;

    IF p_envios IS NOT NULL AND jsonb_array_length(p_envios) > 0 THEN
        INSERT INTO public.interfarmacias_envios (
            id_envio_global,
            id_envio,
            suc_origen_id,
            suc_origen_nombre,
            suc_destino_id,
            suc_destino_nombre,
            fecha_envio,
            fecha_recepcion,
            id_estado_plex,
            estado,
            total_skus,
            unidades_enviadas,
            unidades_recibidas,
            operador_envio,
            operador_recepcion,
            descripcion,
            sincronizado_en
        )
        SELECT
            x.id_envio_global,
            x.id_envio,
            x.suc_origen_id,
            x.suc_origen_nombre,
            x.suc_destino_id,
            x.suc_destino_nombre,
            x.fecha_envio,
            x.fecha_recepcion,
            x.id_estado_plex,
            x.estado,
            coalesce(x.total_skus, 0),
            coalesce(x.unidades_enviadas, 0),
            x.unidades_recibidas,
            x.operador_envio,
            x.operador_recepcion,
            x.descripcion,
            coalesce(x.sincronizado_en, NOW())
        FROM jsonb_to_recordset(p_envios) AS x(
            id_envio_global BIGINT,
            id_envio BIGINT,
            suc_origen_id INTEGER,
            suc_origen_nombre TEXT,
            suc_destino_id INTEGER,
            suc_destino_nombre TEXT,
            fecha_envio TIMESTAMPTZ,
            fecha_recepcion TIMESTAMPTZ,
            id_estado_plex SMALLINT,
            estado TEXT,
            total_skus INTEGER,
            unidades_enviadas NUMERIC(12, 2),
            unidades_recibidas NUMERIC(12, 2),
            operador_envio TEXT,
            operador_recepcion TEXT,
            descripcion TEXT,
            sincronizado_en TIMESTAMPTZ
        )
        ON CONFLICT (id_envio_global) DO UPDATE SET
            id_envio = EXCLUDED.id_envio,
            suc_origen_id = EXCLUDED.suc_origen_id,
            suc_origen_nombre = EXCLUDED.suc_origen_nombre,
            suc_destino_id = EXCLUDED.suc_destino_id,
            suc_destino_nombre = EXCLUDED.suc_destino_nombre,
            fecha_envio = EXCLUDED.fecha_envio,
            fecha_recepcion = EXCLUDED.fecha_recepcion,
            id_estado_plex = EXCLUDED.id_estado_plex,
            estado = CASE
                WHEN public.interfarmacias_envios.auditado THEN 'Auditado'
                ELSE EXCLUDED.estado
            END,
            total_skus = EXCLUDED.total_skus,
            unidades_enviadas = EXCLUDED.unidades_enviadas,
            unidades_recibidas = EXCLUDED.unidades_recibidas,
            operador_envio = EXCLUDED.operador_envio,
            operador_recepcion = EXCLUDED.operador_recepcion,
            descripcion = EXCLUDED.descripcion,
            sincronizado_en = EXCLUDED.sincronizado_en;

        GET DIAGNOSTICS v_envios_count = ROW_COUNT;
    END IF;

    IF p_lineas IS NOT NULL AND jsonb_array_length(p_lineas) > 0 THEN
        INSERT INTO public.interfarmacias_lineas (
            id_envio_global,
            orden,
            id_producto,
            ean,
            producto,
            laboratorio,
            rubro,
            cantidad_enviada,
            cantidad_recibida,
            costo_ppp,
            lote_vto,
            lote_fecha_vto
        )
        SELECT
            x.id_envio_global,
            x.orden,
            x.id_producto,
            coalesce(x.ean, ''),
            x.producto,
            coalesce(x.laboratorio, ''),
            coalesce(x.rubro, ''),
            coalesce(x.cantidad_enviada, 0),
            x.cantidad_recibida,
            coalesce(x.costo_ppp, 0),
            x.lote_vto,
            x.lote_fecha_vto
        FROM jsonb_to_recordset(p_lineas) AS x(
            id_envio_global BIGINT,
            orden INTEGER,
            id_producto BIGINT,
            ean TEXT,
            producto TEXT,
            laboratorio TEXT,
            rubro TEXT,
            cantidad_enviada NUMERIC(12, 2),
            cantidad_recibida NUMERIC(12, 2),
            costo_ppp NUMERIC(14, 2),
            lote_vto TEXT,
            lote_fecha_vto DATE
        )
        ON CONFLICT (id_envio_global, id_producto, orden) DO UPDATE SET
            ean = EXCLUDED.ean,
            producto = EXCLUDED.producto,
            laboratorio = EXCLUDED.laboratorio,
            rubro = EXCLUDED.rubro,
            cantidad_enviada = EXCLUDED.cantidad_enviada,
            cantidad_recibida = EXCLUDED.cantidad_recibida,
            costo_ppp = EXCLUDED.costo_ppp,
            lote_vto = EXCLUDED.lote_vto,
            lote_fecha_vto = EXCLUDED.lote_fecha_vto;

        GET DIAGNOSTICS v_lineas_count = ROW_COUNT;
    END IF;

    -- Reconciliar envios 'Abierto' (F10 sin F12): eliminar los que ya cerraron (F12) o se anularon
    IF p_abiertos_activos IS NOT NULL THEN
        DELETE FROM public.interfarmacias_envios
        WHERE estado = 'Abierto'
          AND NOT (id_envio_global = ANY(p_abiertos_activos));
        GET DIAGNOSTICS v_abiertos_purgados = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object(
        'envios_upsert', v_envios_count,
        'lineas_upsert', v_lineas_count,
        'abiertos_purgados', v_abiertos_purgados
    );
END;
$$;

REVOKE ALL ON FUNCTION public.sincronizar_interfarmacias_lote(JSONB, JSONB, BIGINT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sincronizar_interfarmacias_lote(JSONB, JSONB, BIGINT[]) TO authenticated;
