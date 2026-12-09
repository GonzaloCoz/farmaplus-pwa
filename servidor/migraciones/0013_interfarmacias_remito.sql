-- Migracion 0013: Campos adicionales para emitir el remito exacto de Interfarmacias (estilo Plex)
-- Agrega troquel, precio_pvp, unidades sueltas en interfarmacias_lineas y origen_fiscal en interfarmacias_envios.

ALTER TABLE public.interfarmacias_envios
    ADD COLUMN IF NOT EXISTS origen_fiscal JSONB;

ALTER TABLE public.interfarmacias_lineas
    ADD COLUMN IF NOT EXISTS troquel TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS precio_pvp NUMERIC(14, 2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS unidades_sueltas_enviadas INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS unidades_sueltas_recibidas INTEGER NOT NULL DEFAULT 0;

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
            origen_fiscal,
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
            x.origen_fiscal,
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
            origen_fiscal JSONB,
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
            origen_fiscal = COALESCE(EXCLUDED.origen_fiscal, public.interfarmacias_envios.origen_fiscal),
            sincronizado_en = EXCLUDED.sincronizado_en;

        GET DIAGNOSTICS v_envios_count = ROW_COUNT;
    END IF;

    IF p_lineas IS NOT NULL AND jsonb_array_length(p_lineas) > 0 THEN
        INSERT INTO public.interfarmacias_lineas (
            id_envio_global,
            orden,
            id_producto,
            ean,
            troquel,
            producto,
            laboratorio,
            rubro,
            cantidad_enviada,
            cantidad_recibida,
            unidades_sueltas_enviadas,
            unidades_sueltas_recibidas,
            precio_pvp,
            costo_ppp,
            lote_vto,
            lote_fecha_vto
        )
        SELECT
            x.id_envio_global,
            x.orden,
            x.id_producto,
            coalesce(x.ean, ''),
            coalesce(x.troquel, ''),
            x.producto,
            coalesce(x.laboratorio, ''),
            coalesce(x.rubro, ''),
            coalesce(x.cantidad_enviada, 0),
            x.cantidad_recibida,
            coalesce(x.unidades_sueltas_enviadas, 0),
            coalesce(x.unidades_sueltas_recibidas, 0),
            coalesce(x.precio_pvp, 0),
            coalesce(x.costo_ppp, 0),
            x.lote_vto,
            x.lote_fecha_vto
        FROM jsonb_to_recordset(p_lineas) AS x(
            id_envio_global BIGINT,
            orden INTEGER,
            id_producto BIGINT,
            ean TEXT,
            troquel TEXT,
            producto TEXT,
            laboratorio TEXT,
            rubro TEXT,
            cantidad_enviada NUMERIC(12, 2),
            cantidad_recibida NUMERIC(12, 2),
            unidades_sueltas_enviadas INTEGER,
            unidades_sueltas_recibidas INTEGER,
            precio_pvp NUMERIC(14, 2),
            costo_ppp NUMERIC(14, 2),
            lote_vto TEXT,
            lote_fecha_vto DATE
        )
        ON CONFLICT (id_envio_global, id_producto, orden) DO UPDATE SET
            ean = EXCLUDED.ean,
            troquel = EXCLUDED.troquel,
            producto = EXCLUDED.producto,
            laboratorio = EXCLUDED.laboratorio,
            rubro = EXCLUDED.rubro,
            cantidad_enviada = EXCLUDED.cantidad_enviada,
            cantidad_recibida = EXCLUDED.cantidad_recibida,
            unidades_sueltas_enviadas = EXCLUDED.unidades_sueltas_enviadas,
            unidades_sueltas_recibidas = EXCLUDED.unidades_sueltas_recibidas,
            precio_pvp = EXCLUDED.precio_pvp,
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


-- Catalogo de datos fiscales de sucursales (editable en base, sin hardcodeo en frontend)
CREATE TABLE IF NOT EXISTS public.sucursales_fiscales (
    branch_id INTEGER PRIMARY KEY,
    branch_name TEXT NOT NULL,
    nombre TEXT NOT NULL,
    razon_social TEXT NOT NULL DEFAULT '',
    domicilio TEXT NOT NULL DEFAULT '',
    ciudad TEXT NOT NULL DEFAULT '',
    provincia TEXT NOT NULL DEFAULT '',
    cod_postal TEXT NOT NULL DEFAULT '',
    telefono TEXT NOT NULL DEFAULT '',
    cuit TEXT NOT NULL DEFAULT '',
    iibb TEXT NOT NULL DEFAULT '',
    condicion_iva TEXT NOT NULL DEFAULT 'RI',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.sucursales_fiscales ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sucursales_fiscales FROM anon, authenticated;
GRANT SELECT ON TABLE public.sucursales_fiscales TO authenticated;
GRANT INSERT, UPDATE ON TABLE public.sucursales_fiscales TO authenticated;

DROP POLICY IF EXISTS rls_sucursales_fiscales_lectura ON public.sucursales_fiscales;
CREATE POLICY rls_sucursales_fiscales_lectura ON public.sucursales_fiscales
    FOR SELECT TO authenticated
    USING (TRUE);

DROP POLICY IF EXISTS rls_sucursales_fiscales_edicion ON public.sucursales_fiscales;
CREATE POLICY rls_sucursales_fiscales_edicion ON public.sucursales_fiscales
    FOR ALL TO authenticated
    USING (public.es_auditor_interfarmacia())
    WITH CHECK (public.es_auditor_interfarmacia());

INSERT INTO public.sucursales_fiscales (
    branch_id, branch_name, nombre, razon_social, domicilio, ciudad, provincia, cod_postal, telefono, cuit, iibb, condicion_iva
) VALUES
    (2, 'PARQUE PATRICIOS', 'FARMAPLUS PARQUE PATRICIOS', 'VILLACH SRL', 'AV CASEROS 2827', 'CASEROS', 'CAPITAL FEDERAL', '1678', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (4, 'RETIRO II', 'FARMAPLUS RETIRO II', 'SUPERFARMA S.A.', 'AV. CORDOBA 533', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (5, 'RECOLETA IV', 'FARMAPLUS RECOLETA IV', 'VILLACH SRL', 'AV. PUEYRREDON 1673', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (6, 'RECOLETA II', 'FARMAPLUS RECOLETA II', 'SUPERFARMA SA', 'AV. LAS HERAS 2273', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (7, 'BELGRANO', 'FARMAPLUS BELGRANO', 'SUPERFARMA S.A.', 'AV. CABILDO 1566', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (8, 'MICROCENTRO II', 'FARMAPLUS MICROCENTRO II', 'SUPERFARMA SA', 'AV DE MAYO 675 CABA', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (9, 'CABALLITO III', 'FARMACIA CABALLITO III', 'SUPERFARMA S.A.', 'AV RIVADAVIA 4718', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (10, 'RECOLETA', 'FARMAPLUS RECOLETA', 'SUPERFARMA SA', 'PACHECO DE MELO 2402', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (11, 'POMPEYA', 'FARMAPLUS POMPEYA', 'SUPERFARMA SA', 'AV. SAENZ 1187', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (12, 'DEVOTO', 'FARMAPLUS DEVOTO', 'SUPERFARMA SA', 'AV BEIRO 5402', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (13, 'RECOLETA III', 'FARMAPLUS RECOLETA III', 'SUPERFARMA SA', 'AV PUEYRREDON 1428', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (14, 'LAS CANITAS', 'FARMAPLUS LAS CANITAS', 'SUPERFARMA S.A.', 'MAURE 1691', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (15, 'PALERMO', 'FARMAPLUS PALERMO', 'SUPERFARMA SA', 'SAN MARTIN DE TOURS 2976', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (16, 'TRIBUNALES', 'FARMAPLUS TRIBUNALES', 'SUPERFARMA SA', 'URUGUAY 477', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (17, 'RETIRO', 'FARMAPLUS RETIRO', 'SUPERFARMA S.A.', 'RECONQUISTA 1015', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (18, 'NUNEZ', 'FARMAPLUS NUNEZ', 'SUPERFARMA S.A.', 'AV. CABILDO 3834', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (19, 'RECOLETA V', 'FARMAPLUS RECOLETA V', 'SUPERFARMA SA', 'AV CORDOBA 2501 CABA', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '104438403', 'RI'),
    (20, 'CABALLITO', 'FARMAPLUS CABALLITO I', 'SUPERFARMA SA', 'AV. RIVADAVIA 5014', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (21, 'CABALLITO II', 'FARMAPLUS CABALLITO II', 'SUPERFARMA SA', 'AV. JOSE MARIA MORENO 99', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (22, 'FLORES', 'FARMAPLUS FLORES', 'SUPERFARMA SA', 'AV. RIVADAVIA 6854', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (23, 'SAN ISIDRO', 'FARMAPLUS SAN ISIDRO', 'PHARMAKION SCS', 'AV. D. CARMAN 621', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70716326-3', '30707162363', 'RI'),
    (24, 'BECCAR', 'FARMAPLUS BECCAR', 'SAN ISIDRO LOMAS SCS', 'AV SUCRE 2143', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70882606-1', '30708826061', 'RI'),
    (25, 'SAN ISIDRO II', 'FARMAPLUS SAN ISIDRO II', 'FARMACEUTICA ROLON SCS', 'AV CENTENARIO 700', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70966661-0', '30709666610', 'RI'),
    (26, 'BELGRANO VI', 'FARMAPLUS BELGRANO VI', 'VILLACH SRL', 'AV. LIBERTADOR 6283 - CABA -', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (27, 'MICROCENTRO', 'FARMAPLUS MICROCENTRO', 'SUPERFARMA SA', 'AV CORRIENTES 400', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (28, 'BELGRANO V', 'FARMAPLUS BELGRANO V', 'SUPERFARMA S.A.', 'ECHEVERRIA 3187', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '', '30-70869087-9', '1130615-07', 'RI'),
    (29, 'VILLA URQUIZA', 'FARMAPLUS VILLA URQUIZA', 'SUPERFARMA S.A', 'AV. TRIUNVIRATO 4602', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (30, 'VILLA DEL PARQUE', 'FARMAPLUS VILLA DEL PARQUE', 'SUPERFARMA SA', 'AV. NAZCA 2301', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (31, 'VILLA URQUIZA II', 'FARMAPLUS VILLA URQUIZA II', 'SUPERFARMA SA', 'AV. TRIUNVIRATO 3749', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (32, 'VILLA URQUIZA III', 'FARMAPLUS VILLA URQUIZA III', 'SUPERFARMA SA', 'AV. TRIUNVIRATO 4499', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (35, 'BERAZATEGUI II', 'FARMAPLUS BERAZATEGUI II', 'FARMACIA ITURRE SCS', 'LISANDO DE LA TORRE 1596', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70761739-6', '30707617396', 'RI'),
    (36, 'BERAZATEGUI', 'FARMAPLUS BERAZATEGUI', 'BENE GROUP SCS', 'AV 14 PRES. JUAN DOMINGO PERON 4998', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70974978-8', '', 'RI'),
    (37, 'QUILMES', 'FARMAPLUS QUILMES', 'FARMACIA PRIETO CENTRO', 'ALSINA 127', 'CAPITAL FEDERAL', 'BUENOS AIRES', '1002', '08105557777', '30-70797740-6', '30707977406', 'RI'),
    (38, 'BELGRANO IV', 'FARMAPLUS BELGRANO IV', 'SUPERBUT S.A.', 'AV. CABILDO 2178', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '', '30-71705673-2', '160242409', 'RI'),
    (39, 'BELGRANO III', 'FARMAPLUS BELGRANO III', 'PEDIDOS FARMA SA', 'AV CABILDO 2540', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-71704659-1', '30717046591', 'RI'),
    (40, 'VILLA CRESPO', 'FARMAPLUS VILLA CRESPO', 'VILLACH SRL', 'AV. CORRIENTES 5270 - CABA -', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (42, 'BARRACAS', 'FARMAPLUS BARRACAS', 'VILLACH SRL', 'AV. MONTES DE OCA 895', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (43, 'BELGRANO II', 'FARMAPLUS BELGRANO II', 'SUPERFARMA S.A.', 'JURAMENTO 2741', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-70869087-9', '113061507', 'RI'),
    (44, 'VILLA BALLESTER', 'FARMAPLUS VILLA BALLESTER', 'ANTIGUA FARMACIA DEL AGUILA S.C.S', 'ALVEAR 2640', 'VILLA BALLESTER', 'BUENOS AIRES', '1653', '08105557777', '30-66252175-9', '30662521759', 'RI'),
    (45, 'VILLA BALLESTER II', 'FARMAPLUS VILLA BALLESTER II', 'FARMACIA DEL AGUILA DOS S.C.S.', 'ALMIRANTE BROWN 3096', 'VILLA BALLESTER', 'BUENOS AIRES', '1653', '08105557777', '33-68473523-9', '33684735239', 'RI'),
    (46, 'SAN MIGUEL', 'FARMAPLUS SAN MIGUEL', 'FARMACIA SOCIAL DEL AGUILA S.C.S.', 'AV. RICARDO BALBIN 1346', 'SAN MIGUEL', 'BUENOS AIRES', '1663', '08105557777', '30-68872153-5', '30688721535', 'RI'),
    (47, 'VILLA DEL PARQUE II', 'FARMAPLUS VILLA DEL PARQUE II', 'VILLACH SRL', 'CUENCA 3190', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (48, 'PARQUE CENTENARIO', 'FARMAPLUS PARQUE CENTENARIO', 'VILLACH SRL', 'HIDALGO 775', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (49, 'PILAR', 'FARMAPLUS PILAR', 'SCHUBERT 1950 SCS', 'SCHUBERT 1950', 'PILAR', 'BUENOS AIRES', '1629', '08105557777', '30-71779982-4', '30717799824', 'RI'),
    (53, 'BELGRANO VII', 'FARMAPLUS BELGRANO VII', 'FARMACIA DANESA SRL', 'AV. CABILDO 2171', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-52636082-2', '015387408', 'RI'),
    (54, 'PALERMO II', 'FARMAPLUS PALERMO II', 'FARMACIA DANESA SRL', 'GUEMES 3302', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-52636082-2', '015387408', 'RI'),
    (55, 'BELGRANO VIII', 'FARMAPLUS BELGRANO VIII', 'FARMACIA DANESA SRL', 'AV CONGRESO 2486', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-52636082-2', '015387408', 'RI'),
    (56, 'CABALLITO IV', 'FARMAPLUS CABALLITO IV', 'FARMACIA DANESA SRL', 'AV. RIVADAVIA 4502', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-52636082-2', '015387408', 'RI'),
    (58, 'VILLA LURO', 'FARMAPLUS VILLA LURO', 'VILLACH S.R.L', 'AV LOPE DE VEGA 1397', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08005557777', '30-68728807-2', '099901806', 'RI'),
    (59, 'PALERMO III', 'FARMAPLUS PALERMO III', 'VILLACH SRL', 'AV SANTA FE 3350', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-68728807-2', '99901806', 'RI'),
    (60, 'CHACARITA', 'FARMAPLUS CHACARITA', 'VILLACH SRL', 'AV. FEDERICO LACROZE 3642', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810-555-7777', '30-68728807-2', '99901006', 'RI'),
    (61, 'GONZALEZ CATAN', 'FARMAPLUS GONZALEZ CATAN', 'FARMACIA ZIMERMAN S.C.S.', 'DR. EQUIZA 4171', 'GONZALEZ CATAN', 'BUENOS AIRES', '1759', '0810 555 7777', '30-66025016-2', '30660250162', 'RI'),
    (62, 'MORON', 'FARMAPLUS MORON', 'FARMACIA GUERRA S.C.S.', 'URUGUAY 265', 'MORON', 'BUENOS AIRES', '1708', '0810 555 7777', '30-57857864-8', '30578578648', 'RI'),
    (63, 'RAMOS MEJIA II', 'FARMAPLUS RAMOS MEJIA II', 'FARMACIA ESTUDIANTIL S.C.S.', 'AV RIVADAVIA 13236', 'RAMOS MEJIA', 'BUENOS AIRES', '1704', '0810 555 7777', '30-70346516-8', '30703465168', 'RI'),
    (64, 'RAMOS MEJIA', 'FARMAPLUS RAMOS MEJIA', 'FARMACIA SAN JUAN, RAMOS MEJIA SCS', 'DR GABRIEL ARDOINO 640', 'RAMOS MEJIA', 'BUENOS AIRES', '1704', '0810 555 7777', '30-71595708-2', '30715957082', 'RI'),
    (65, 'BOEDO', 'FARMAPLUS BOEDO', 'FARMACIA DANESA SRL', 'AVENIDA BOEDO 749', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '08105557777', '30-52636082-2', '015387408', 'RI'),
    (66, 'DEVOTO II', 'FARMAPLUS DEVOTO II', 'VILLACH SRL', 'NUEVA YORK 4074', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-68728807-2', '99901806', 'RI'),
    (67, 'GONZALEZ CATAN II', 'FARMAPLUS GONZALEZ CATAN II', 'ESTILO SALUD GC SCS', 'DR ENRIQUE SIMON PEREZ 4780', 'GONZALEZ CATAN', 'BUENOS AIRES', '1759', '0810 555 7777', '30-70949289-2', '30709492892', 'RI'),
    (68, 'GONZALEZ CATAN III', 'FARMAPLUS GONZALEZ CATAN III', 'FARMACIA OYHARZABAL SCS', 'ICALMA 7648', 'GONZALEZ CATAN', 'BUENOS AIRES', '1759', '0810 555 7777', '30-68020057-9', '30680200579', 'RI'),
    (69, 'RAMOS MEJIA III', 'FARMAPLUS RAMOS MEJIA III', 'FARMACIA PROFESIONAL RAMOS MEJIA', 'AV DE MAYO 1212', 'RAMOS MEJIA', 'BUENOS AIRES', '1704', '0810 555 7777', '30-71539187-9', '', 'RI'),
    (71, 'PADUA', 'FARMAPLUS PADUA', 'NUEVA PROFESIONAL FARMACEUTICA SCS', 'AV PRESIDENTE JUAN DOMINGO PERON 23870', 'SAN ANTONIO DE PADUA', 'BUENOS AIRES', '1718', '0810 555 7777', '30-71160045-7', '30711600457', 'RI'),
    (72, 'MERCEDES', 'FARMAPLUS MERCEDES', 'FARMACIA CABALLERO SCS', 'CALLE 27 NRO 548', 'MERCEDES', 'BUENOS AIRES', '6600', '0810 555 7777', '30-70712435-7', '30707124357', 'RI'),
    (73, 'ESCOBAR', 'FARMAPLUS ESCOBAR', 'FARMACIA PUERTOS S. C. S.', 'COLECTORA RUTA 25 9605 - LOCAL 1', 'PILAR', 'BUENOS AIRES', '1629', '0810 555 7777', '30-71867313-1', '', 'RI'),
    (74, 'PALERMO IV', 'FARMAPLUS PALERMO IV', 'VILLACH SRL', 'AV CORDOBA 3949', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-68728807-2', '99901806', 'RI'),
    (75, 'DEVOTO III', 'FARMACIA CANTILO', 'VILLACH SRL', 'AV LOPE DE VEGA 3249', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-68728807-2', '99901806', 'RI'),
    (76, 'PILAR II', 'FARMAPLUS PILAR II', 'FARMACIA GENCIANA S. C. S.', 'FLORIDA 9350', 'DEL VISO', 'BUENOS AIRES', '1669', '0810 555 7777', '30-71869505-4', '30718695054', 'RI'),
    (105, 'BALVANERA', 'FARMAPLUS BALVANERA', 'SUPERFARMA S.A.', 'AV. RIVADAVIA 2101', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-70869087-9', '113061507', 'RI'),
    (106, 'BALVANERA II', 'FARMACIA PORTEÑA', 'SUPERFARMA S.A.', 'SARMIENTO 2102', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-70869087-9', '113061507', 'RI'),
    (107, 'COLEGIALES', 'FARMAPLUS COLEGIALES', 'SUPERFARMA S.A.', 'AV. LACROZE 2599', 'CAPITAL FEDERAL', 'CAPITAL FEDERAL', '1002', '0810 555 7777', '30-70869087-9', '113061507', 'RI')
ON CONFLICT (branch_id) DO UPDATE SET
    branch_name = EXCLUDED.branch_name,
    nombre = EXCLUDED.nombre,
    razon_social = EXCLUDED.razon_social,
    domicilio = EXCLUDED.domicilio,
    ciudad = EXCLUDED.ciudad,
    provincia = EXCLUDED.provincia,
    cod_postal = EXCLUDED.cod_postal,
    telefono = EXCLUDED.telefono,
    cuit = EXCLUDED.cuit,
    iibb = EXCLUDED.iibb,
    condicion_iva = EXCLUDED.condicion_iva,
    updated_at = NOW();

-- Normalizar registros previos de Belgrano VII - Danesa -> Belgrano VII
UPDATE public.interfarmacias_envios
SET suc_origen_nombre = 'Belgrano VII'
WHERE suc_origen_nombre ~* '^belgrano\s+vii\s*-\s*danesa$';

UPDATE public.interfarmacias_envios
SET suc_destino_nombre = 'Belgrano VII'
WHERE suc_destino_nombre ~* '^belgrano\s+vii\s*-\s*danesa$';
