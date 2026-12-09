use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use almacen::{ArticuloPadron, CodigoBarra};
use comun::{ErrorNucleo, SucursalId};
use mysql::prelude::Queryable;
use mysql::{OptsBuilder, Pool, PoolConstraints, PoolOpts, PooledConn, Row, TxOpts, Value};
use serde::{Deserialize, Serialize};

use crate::red::{candidatos_anfitrion, InfoSucursal};
use crate::sesion::EstadoTerminalLocal;

/// Factor multiplicador canonico por sucursal para componer `IDGlobal` en Plex.
pub const FACTOR_ID_GLOBAL: u64 = 10_000_000;

/// Configuracion de sesion MySQL requerida antes de consultar codigos alternativos agrupados.
pub const CONFIG_SESSION_GROUP_CONCAT: &str = "SET SESSION group_concat_max_len = 65535;";

const MOTIVO_BASE_CICLICO: &str = "INVENTARIO CICLICO";

const CONSULTA_PADRON_ACTIVOS: &str = "\
SELECT \
    P.IDProducto AS id_producto, \
    P.Troquel AS troquel, \
    P.Codebar AS ean, \
    CONCAT(P.Producto, ' ', IFNULL(P.Presentacion, '')) AS producto, \
    IFNULL(S.Cantidad, 0) AS stock, \
    IFNULL(NULLIF(P.costoPPP, 0), P.Costo) AS costo, \
    P.UltimoPrecio AS precio, \
    P.visible AS visible, \
    IFNULL(P.trazable, 0) AS trazable, \
    IFNULL(P.gtin, '') AS gtin, \
    GROUP_CONCAT(DISTINCT PC.codebar SEPARATOR ', ') AS CodigosBarraAlternativos, \
    L.Nombre AS Laboratorio, \
    R.Nombre AS Rubro, \
    SR.Nombre AS SubRubro, \
    IFNULL(P.IdProductoPadre, 0) AS id_producto_padre, \
    IFNULL(P.UnidadesPadre, 0) AS unidades_padre, \
    IFNULL(PP.Codebar, '') AS parent_ean, \
    TRIM(CONCAT(IFNULL(PP.Producto, ''), ' ', IFNULL(PP.Presentacion, ''))) AS parent_name, \
    P.Activo AS activo \
FROM productos P \
JOIN stock S ON S.IDProducto = P.IDProducto \
LEFT JOIN productoscodebars PC ON PC.IDProducto = P.IDProducto \
LEFT JOIN laboratorios L ON L.IDLaboratorio = P.IDLaboratorio \
LEFT JOIN rubros R ON R.IDRubro = P.IDRubro \
LEFT JOIN subrubros SR ON SR.IDSubRubro = P.IDSubRubro \
LEFT JOIN productos PP ON PP.IDProducto = P.IdProductoPadre \
WHERE (P.Activo = 'S' OR P.Activo = '1') \
  AND (P.servicio = 0 OR P.servicio IS NULL) \
  AND (P.visible = 1 OR P.visible = '1') \
GROUP BY P.IDProducto \
ORDER BY P.IDProducto ASC";

const CONSULTA_PADRON_COMPLETO: &str = "\
SELECT \
    P.IDProducto AS id_producto, \
    P.Troquel AS troquel, \
    P.Codebar AS ean, \
    CONCAT(P.Producto, ' ', IFNULL(P.Presentacion, '')) AS producto, \
    IFNULL(S.Cantidad, 0) AS stock, \
    IFNULL(NULLIF(P.costoPPP, 0), P.Costo) AS costo, \
    P.UltimoPrecio AS precio, \
    P.visible AS visible, \
    IFNULL(P.trazable, 0) AS trazable, \
    IFNULL(P.gtin, '') AS gtin, \
    GROUP_CONCAT(DISTINCT PC.codebar SEPARATOR ', ') AS CodigosBarraAlternativos, \
    L.Nombre AS Laboratorio, \
    R.Nombre AS Rubro, \
    SR.Nombre AS SubRubro, \
    IFNULL(P.IdProductoPadre, 0) AS id_producto_padre, \
    IFNULL(P.UnidadesPadre, 0) AS unidades_padre, \
    IFNULL(PP.Codebar, '') AS parent_ean, \
    TRIM(CONCAT(IFNULL(PP.Producto, ''), ' ', IFNULL(PP.Presentacion, ''))) AS parent_name, \
    P.Activo AS activo \
FROM productos P \
JOIN stock S ON S.IDProducto = P.IDProducto \
LEFT JOIN productoscodebars PC ON PC.IDProducto = P.IDProducto \
LEFT JOIN laboratorios L ON L.IDLaboratorio = P.IDLaboratorio \
LEFT JOIN rubros R ON R.IDRubro = P.IDRubro \
LEFT JOIN subrubros SR ON SR.IDSubRubro = P.IDSubRubro \
LEFT JOIN productos PP ON PP.IDProducto = P.IdProductoPadre \
WHERE (P.servicio = 0 OR P.servicio IS NULL) \
GROUP BY P.IDProducto \
ORDER BY P.IDProducto ASC";

/// Motivo de ajuste de inventario reconocido por el esquema local de Plex.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum MotivoAjusteLocal {
    BajaFaltante = 1,
    AltaSobrante = 9,
}

impl MotivoAjusteLocal {
    /// Codigo numerico esperado por `stock_operaciones.idMotivoOpStock`.
    pub fn codigo_plex(self) -> u8 {
        self as u8
    }

    /// Referencia escrita en `stockmovimientos.Referencia`.
    pub fn referencia_movimiento(self) -> &'static str {
        match self {
            Self::BajaFaltante => "Baja de Stock",
            Self::AltaSobrante => "Alta de Stock",
        }
    }
}

/// Renglon individual validado para impactar un ajuste de inventario local.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenglonAjusteLocal {
    pub producto_id: Option<String>,
    pub codigo: String,
    pub cantidad: f64,
    pub motivo: MotivoAjusteLocal,
}

/// Lote autorizado e idempotente listo para ejecutarse contra la base local de sucursal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoteAjusteLocal {
    pub sucursal_id: SucursalId,
    pub id_idempotencia: String,
    pub huella_idempotencia: String,
    pub observacion: String,
    pub operador: Option<String>,
    pub terminal: Option<String>,
    pub bajas: Vec<RenglonAjusteLocal>,
    pub altas: Vec<RenglonAjusteLocal>,
}

impl LoteAjusteLocal {
    /// Cantidad total de renglones incluidos entre bajas y altas.
    pub fn total_renglones(&self) -> usize {
        self.bajas.len() + self.altas.len()
    }
}

/// Parametros tipados de conexion hacia la base MySQL de la sucursal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfiguracionMysql {
    pub anfitrion: String,
    pub puerto: u16,
    pub usuario: String,
    pub credencial: Option<String>,
    pub base_datos: String,
    pub tiempo_espera_ms: u64,
}

/// Resultado consolidado luego de aplicar o verificar un lote de ajuste en Plex.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResultadoAjusteLocal {
    pub id_operacion_baja: Option<u64>,
    pub id_operacion_alta: Option<u64>,
    pub id_global_baja: Option<u64>,
    pub id_global_alta: Option<u64>,
    pub total_bajas: usize,
    pub total_altas: usize,
    pub anfitrion_conectado: String,
    pub ya_existia_idempotente: bool,
}

/// Datos fiscales de la sucursal origen para emitir el remito estilo Plex.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OrigenFiscalCrudo {
    pub razon_social: String,
    pub domicilio: String,
    pub ciudad: String,
    pub provincia: String,
    pub cod_postal: String,
    pub telefono: String,
    pub cuit: String,
    pub iibb: String,
    pub condicion_iva: String,
}

/// Cabecera de envio interfarmacia leida en solo lectura desde `onze_center.envios`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnvioInterfarmaciaCrudo {
    pub id_envio: u64,
    pub id_envio_global: u64,
    pub fecha_envio: String,
    pub fecha_recepcion: Option<String>,
    pub descripcion: String,
    pub suc_origen: i32,
    pub origen_nombre: String,
    pub suc_destino: i32,
    pub destino_nombre: String,
    pub id_estado: i32,
    pub operador_envio: String,
    pub operador_recepcion: Option<String>,
    pub origen_fiscal: Option<OrigenFiscalCrudo>,
}

/// Linea de producto de un envio interfarmacia leida desde `onze_center.envioslineas`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LineaInterfarmaciaCruda {
    pub id_envio_global: u64,
    pub orden: i32,
    pub id_producto: u64,
    pub ean: String,
    pub troquel: String,
    pub producto: String,
    pub laboratorio: String,
    pub rubro: String,
    pub cantidad_enviada: f64,
    pub cantidad_recibida: Option<f64>,
    pub unidades_sueltas_enviadas: i32,
    pub unidades_sueltas_recibidas: i32,
    pub precio_pvp: f64,
    pub costo_ppp: f64,
    pub lote_vto: Option<String>,
    pub lote_fecha_vto: Option<String>,
}

/// Paquete completo de envios interfarmacias + lineas devuelto al frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResultadoInterfarmaciasMysql {
    pub envios: Vec<EnvioInterfarmaciaCrudo>,
    pub lineas: Vec<LineaInterfarmaciaCruda>,
}

/// SKU trazable (`productos.trazable = 1`) con stock contable y conteo de series por estado ANMAT.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkuTrazableCrudo {
    pub sucursal_id: i32,
    pub sucursal_sigla: String,
    pub sucursal_nombre: String,
    pub id_producto: u64,
    pub troquel: String,
    pub ean: String,
    pub descripcion: String,
    pub laboratorio: String,
    pub rubro: String,
    pub pvp: f64,
    pub costo: f64,
    pub stock_plex: f64,
    pub series_habilitadas: i64,
    pub series_inhabilitadas: i64,
    pub series_pendientes: i64,
    pub series_dispensadas: i64,
    pub total_series_historico: i64,
}

/// Serie viva habilitada (`trazastock.IdTrazaStockEstado = 3`) enriquecida con datos de recepcion.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SerieTrazableCruda {
    pub sucursal_id: i32,
    pub id_producto: u64,
    pub serie: String,
    pub lote: String,
    /// `YYYY-MM-DD`
    pub vencimiento: Option<String>,
    pub estado: String,
    pub gtin: String,
    pub proveedor: String,
    pub cuit_proveedor: String,
    pub factura: String,
    pub remito: String,
    /// `YYYY-MM-DD`
    pub fecha_recepcion: Option<String>,
}

/// Sucursal que no pudo consultarse; no interrumpe al resto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SucursalTrazableError {
    pub sucursal_id: i32,
    pub sucursal_nombre: String,
    pub error: String,
}

/// Paquete consolidado de trazables leido desde las sucursales.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResultadoTrazablesMysql {
    pub skus: Vec<SkuTrazableCrudo>,
    pub series: Vec<SerieTrazableCruda>,
    pub sucursales_ok: Vec<i32>,
    pub sucursales_error: Vec<SucursalTrazableError>,
}

/// Calcula el `IDGlobal` de Plex para una sucursal y numero de operacion local.
pub fn calcular_id_global(sucursal_id: SucursalId, id_operacion: u64) -> u64 {
    u64::from(sucursal_id.0)
        .saturating_mul(FACTOR_ID_GLOBAL)
        .saturating_add(id_operacion)
}

fn extraer_huella_idempotencia(id_idempotencia: &str) -> String {
    id_idempotencia
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect()
}

/// Estampa la huella corta de idempotencia `[ID:xxxxxxxx]` sobre la observacion de Plex.
pub fn estampar_observacion_idempotente(motivo_base: &str, id_idempotencia: &str) -> String {
    let base = motivo_base.trim();
    let huella = extraer_huella_idempotencia(id_idempotencia);
    if huella.is_empty() {
        return base.to_owned();
    }
    if contiene_huella_idempotencia(base, id_idempotencia) {
        return base.to_owned();
    }
    if base.is_empty() {
        format!("[ID:{}]", huella)
    } else {
        format!("{} [ID:{}]", base, huella)
    }
}

/// Verifica si una observacion de `stock_operaciones` ya contiene la huella `[ID:xxxxxxxx]`.
pub fn contiene_huella_idempotencia(observacion: &str, id_idempotencia: &str) -> bool {
    let huella = extraer_huella_idempotencia(id_idempotencia);
    if huella.is_empty() {
        return false;
    }
    let marcador = format!("[id:{}]", huella.to_ascii_lowercase());
    observacion.to_ascii_lowercase().contains(&marcador)
}

/// Devuelve la consulta SQL parametrizada de lectura del padron de sucursal.
///
/// Antes de ejecutar esta consulta sobre la conexion se debe aplicar `CONFIG_SESSION_GROUP_CONCAT`.
pub fn consulta_padron_sucursal(incluir_ocultos: bool) -> &'static str {
    if incluir_ocultos {
        CONSULTA_PADRON_COMPLETO
    } else {
        CONSULTA_PADRON_ACTIVOS
    }
}

/// Construye y valida un lote de ajuste exigiendo sesion local activa en Plex y cantidades finitas positivas.
pub fn construir_lote_ajuste(
    sucursal_id: SucursalId,
    id_idempotencia: &str,
    renglones: &[RenglonAjusteLocal],
    estado_terminal: &EstadoTerminalLocal,
) -> Result<LoteAjusteLocal, ErrorNucleo> {
    if !estado_terminal.sesion_iniciada {
        return Err(ErrorNucleo::NoAutorizado);
    }

    let id_limpio = id_idempotencia.trim();
    let huella = extraer_huella_idempotencia(id_limpio);
    if id_limpio.is_empty() || huella.is_empty() || renglones.is_empty() {
        return Err(ErrorNucleo::IntegridadInvalida);
    }

    let mut bajas = Vec::new();
    let mut altas = Vec::new();

    for renglon in renglones {
        if !renglon.cantidad.is_finite() || renglon.cantidad <= 0.0 {
            return Err(ErrorNucleo::IntegridadInvalida);
        }

        let producto_limpio = renglon
            .producto_id
            .as_deref()
            .map(str::trim)
            .filter(|valor| !valor.is_empty())
            .map(str::to_owned);
        let codigo_limpio = renglon.codigo.trim().to_owned();

        if producto_limpio.is_none() && codigo_limpio.is_empty() {
            return Err(ErrorNucleo::IntegridadInvalida);
        }

        let normalizado = RenglonAjusteLocal {
            producto_id: producto_limpio,
            codigo: codigo_limpio,
            cantidad: renglon.cantidad,
            motivo: renglon.motivo,
        };

        match normalizado.motivo {
            MotivoAjusteLocal::BajaFaltante => bajas.push(normalizado),
            MotivoAjusteLocal::AltaSobrante => altas.push(normalizado),
        }
    }

    Ok(LoteAjusteLocal {
        sucursal_id,
        id_idempotencia: id_limpio.to_owned(),
        huella_idempotencia: huella,
        observacion: estampar_observacion_idempotente(MOTIVO_BASE_CICLICO, id_limpio),
        operador: estado_terminal.operador.clone(),
        terminal: estado_terminal.terminal.clone(),
        bajas,
        altas,
    })
}

const MAX_POOLS_MYSQL_CACHE: usize = 64;
const MAX_CONEXIONES_POOL_POR_HOST: usize = 2;
const MAX_HILOS_SUCURSALES_INTERFARMACIAS: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ClavePoolMysql {
    anfitrion: String,
    puerto: u16,
    usuario: String,
    credencial: Option<String>,
    base_datos: String,
    espera_ms: u64,
}

fn cache_pools_mysql() -> &'static Mutex<HashMap<ClavePoolMysql, Pool>> {
    static CACHE: OnceLock<Mutex<HashMap<ClavePoolMysql, Pool>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn espera_mysql_acotada_ms(tiempo_espera_ms: u64) -> u64 {
    if tiempo_espera_ms == 0 {
        5_000
    } else {
        tiempo_espera_ms.clamp(3_000, 15_000)
    }
}

fn construir_pool_opts_mysql() -> PoolOpts {
    let restricciones = PoolConstraints::new(0, MAX_CONEXIONES_POOL_POR_HOST)
        .expect("restricciones de pool MySQL validas");
    PoolOpts::new()
        .with_constraints(restricciones)
        .with_reset_connection(true)
}

fn obtener_pool_cacheado(clave: &ClavePoolMysql) -> Option<Pool> {
    cache_pools_mysql()
        .lock()
        .ok()
        .and_then(|mapa| mapa.get(clave).cloned())
}

fn guardar_pool_cacheado(clave: ClavePoolMysql, pool: Pool) {
    if let Ok(mut mapa) = cache_pools_mysql().lock() {
        if !mapa.contains_key(&clave) && mapa.len() >= MAX_POOLS_MYSQL_CACHE {
            mapa.clear();
        }
        mapa.insert(clave, pool);
    }
}

fn invalidar_pool_cacheado(clave: &ClavePoolMysql) {
    if let Ok(mut mapa) = cache_pools_mysql().lock() {
        mapa.remove(clave);
    }
}

fn construir_opciones_mysql(config: &ConfiguracionMysql, anfitrion: &str) -> OptsBuilder {
    let espera_ms = espera_mysql_acotada_ms(config.tiempo_espera_ms);
    let mut builder = OptsBuilder::new()
        .ip_or_hostname(Some(anfitrion))
        .tcp_port(config.puerto)
        .user(Some(config.usuario.as_str()))
        .db_name(if config.base_datos.trim().is_empty() {
            None
        } else {
            Some(config.base_datos.as_str())
        })
        .tcp_connect_timeout(Some(Duration::from_millis(espera_ms)))
        .read_timeout(Some(Duration::from_secs(45)))
        .write_timeout(Some(Duration::from_secs(15)))
        .pool_opts(construir_pool_opts_mysql());

    if let Some(cred) = config.credencial.as_deref() {
        if !cred.trim().is_empty() {
            builder = builder.pass(Some(cred));
        }
    }

    builder
}

fn clasificar_error_mysql(err: &mysql::Error) -> (ErrorNucleo, bool) {
    match err {
        mysql::Error::MySqlError(detalle) => match detalle.code {
            1044 | 1045 | 1130 => (ErrorNucleo::NoAutorizado, true),
            1049 => (ErrorNucleo::SinConexion, true),
            _ => (ErrorNucleo::SinConexion, false),
        },
        _ => (ErrorNucleo::SinConexion, false),
    }
}

/// Abre una conexion MySQL hacia la sucursal reutilizando un pool global acotado por host (`0..=2` conexiones)
/// y usando unicamente el fallback local `localhost <-> 127.0.0.1`.
pub fn conectar_mysql_sucursal(
    config: &ConfiguracionMysql,
) -> Result<(PooledConn, String), ErrorNucleo> {
    let candidatos = candidatos_anfitrion(&config.anfitrion);
    if candidatos.is_empty() {
        return Err(ErrorNucleo::SinConexion);
    }

    let mut ultimo_error = ErrorNucleo::SinConexion;
    const MAX_REINTENTOS: usize = 2;
    let espera_ms = espera_mysql_acotada_ms(config.tiempo_espera_ms);

    for anfitrion in candidatos {
        let clave = ClavePoolMysql {
            anfitrion: anfitrion.clone(),
            puerto: config.puerto,
            usuario: config.usuario.clone(),
            credencial: config
                .credencial
                .as_deref()
                .filter(|c| !c.trim().is_empty())
                .map(str::to_owned),
            base_datos: config.base_datos.trim().to_owned(),
            espera_ms,
        };

        let (pool, desde_cache) = if let Some(existente) = obtener_pool_cacheado(&clave) {
            (existente, true)
        } else {
            let opciones = construir_opciones_mysql(config, &anfitrion);
            match Pool::new(opciones) {
                Ok(p) => (p, false),
                Err(err) => {
                    let (mapeado, _) = clasificar_error_mysql(&err);
                    ultimo_error = mapeado;
                    continue;
                }
            }
        };

        for intento in 0..=MAX_REINTENTOS {
            if intento > 0 {
                std::thread::sleep(Duration::from_millis(250 * intento as u64));
            }
            match pool.get_conn() {
                Ok(conn) => {
                    if !desde_cache {
                        guardar_pool_cacheado(clave, pool.clone());
                    }
                    return Ok((conn, anfitrion));
                }
                Err(err) => {
                    let (mapeado, fatal) = clasificar_error_mysql(&err);
                    ultimo_error = mapeado;
                    if fatal {
                        break;
                    }
                }
            }
        }

        if desde_cache {
            invalidar_pool_cacheado(&clave);
        }
    }

    Err(ultimo_error)
}

/// Descarga el padron de productos desde MySQL de sucursal aplicando `group_concat_max_len = 65535`.
pub fn cargar_padron_desde_mysql(
    config: &ConfiguracionMysql,
    sucursal_id: SucursalId,
    incluir_ocultos: bool,
    actualizado_en: &str,
) -> Result<Vec<ArticuloPadron>, ErrorNucleo> {
    let (mut conn, _) = conectar_mysql_sucursal(config)?;
    conn.query_drop(CONFIG_SESSION_GROUP_CONCAT)
        .map_err(|_| ErrorNucleo::SinConexion)?;

    let consulta = consulta_padron_sucursal(incluir_ocultos);
    let resultado = conn
        .query_iter(consulta)
        .map_err(|_| ErrorNucleo::SinConexion)?;

    let mut articulos = Vec::new();
    for fila_res in resultado {
        let fila = fila_res.map_err(|_| ErrorNucleo::SinConexion)?;
        if let Some(articulo) = mapear_fila_padron(&fila, sucursal_id, actualizado_en) {
            articulos.push(articulo);
        }
    }

    Ok(articulos)
}

fn deduplicar_sucursales_por_ip(sucursales: &[InfoSucursal]) -> Vec<&InfoSucursal> {
    let mut vistas: HashSet<(&str, u16)> = HashSet::with_capacity(sucursales.len());
    let mut resultado = Vec::with_capacity(sucursales.len());
    for suc in sucursales {
        if suc.id.0 == 1 {
            continue;
        }
        let host = suc.anfitrion_primario.trim();
        if host.is_empty() {
            continue;
        }
        if vistas.insert((host, suc.puerto)) {
            resultado.push(suc);
        }
    }
    resultado
}

fn consultar_pedidos_abiertos_sucursal(
    suc: &InfoSucursal,
    config: &ConfiguracionMysql,
    desde_fecha: &str,
) -> (Vec<EnvioInterfarmaciaCrudo>, Vec<LineaInterfarmaciaCruda>) {
    let mut out_e = Vec::new();
    let mut out_l = Vec::new();

    // Validar IP:puerto literal para evitar resoluciones DNS/NetBIOS lentas
    let addr_str = format!("{}:{}", suc.anfitrion_primario, suc.puerto);
    if addr_str.parse::<std::net::SocketAddr>().is_err() {
        return (out_e, out_l);
    }

    let mut builder = OptsBuilder::new()
        .ip_or_hostname(Some(suc.anfitrion_primario))
        .tcp_port(suc.puerto)
        .user(Some(config.usuario.as_str()))
        .db_name(Some(suc.base_datos))
        .tcp_connect_timeout(Some(Duration::from_secs(3)))
        .read_timeout(Some(Duration::from_secs(10)))
        .write_timeout(Some(Duration::from_secs(5)));
    if let Some(cred) = config.credencial.as_deref() {
        if !cred.trim().is_empty() {
            builder = builder.pass(Some(cred));
        }
    }
    let Ok(mut conn) = mysql::Conn::new(builder) else {
        return (out_e, out_l);
    };

    let sql_open = "\
        SELECT \
            p.IDPedido AS id_envio, \
            IFNULL(NULLIF(p.IDEnvioGlobal, 0), IFNULL(NULLIF(p.NumeroInterno, 0), 0)) AS id_envio_global, \
            TRIM(CONCAT(IFNULL(DATE_FORMAT(p.FechaDesde, '%Y-%m-%d'), ''), ' ', IFNULL(TIME_FORMAT(p.HoraDesde, '%H:%i'), '00:00'))) AS fecha_envio, \
            IFNULL(p.Descripcion, '') AS descripcion, \
            IFNULL(p.SucOrigen, 0) AS suc_origen, \
            IFNULL(so.NombreFantasia, '') AS origen_nombre, \
            IFNULL(p.SucDestino, 0) AS suc_destino, \
            IFNULL(sd.NombreFantasia, '') AS destino_nombre, \
            IFNULL(em.RazonSocial, '') AS ori_razon_social, \
            IFNULL(NULLIF(so.Domicilio, ''), IFNULL(em.Domicilio, '')) AS ori_domicilio, \
            IFNULL(ci.nombre, '') AS ori_ciudad, \
            IFNULL(pv.nombre, '') AS ori_provincia, \
            IFNULL(ci.codPostal, '') AS ori_cp, \
            IFNULL(NULLIF(so.Telefono, ''), IFNULL(em.Telefono, '')) AS ori_telefono, \
            IFNULL(em.Cuit, '') AS ori_cuit, \
            IFNULL(em.IngresosBrutos, '') AS ori_iibb, \
            IFNULL(em.ResponsableIva, '') AS ori_iva \
        FROM pedidos p \
        LEFT JOIN sucursales so ON so.IDSucursal = p.SucOrigen \
        LEFT JOIN empresas em ON em.Empresa = so.IDEmpresa \
        LEFT JOIN ciudades ci ON ci.idCiudad = IFNULL(so.IDCiudad, em.IDCiudad) \
        LEFT JOIN provincias pv ON pv.idProvincia = IFNULL(so.idProvincia, em.IDProvincia) \
        LEFT JOIN sucursales sd ON sd.IDSucursal = p.SucDestino \
        WHERE p.TipoPedido = 'E' \
          AND p.IdEstado = 1 \
          AND IFNULL(p.StockRef, 'N') = 'N' \
          AND p.FechaDesde >= ? \
          AND EXISTS (SELECT 1 FROM pedidoslineas pl WHERE pl.IDPedido = p.IDPedido) \
        ORDER BY p.FechaDesde DESC, p.IDPedido DESC";

    let Ok(open_rows) = conn.exec::<Row, _, _>(sql_open, (desde_fecha,)) else {
        return (out_e, out_l);
    };
    if open_rows.is_empty() {
        return (out_e, out_l);
    }

    let mut ped_to_global: HashMap<u64, u64> = HashMap::new();
    let mut ped_ids: Vec<u64> = Vec::with_capacity(open_rows.len());

    for fila in &open_rows {
        let id_ped = leer_texto(fila, "id_envio").parse::<u64>().unwrap_or(0);
        if id_ped == 0 {
            continue;
        }
        let raw_glob = leer_texto(fila, "id_envio_global").parse::<u64>().unwrap_or(0);
        let id_glob = if raw_glob > 0 {
            raw_glob
        } else {
            u64::from(suc.id.0) * 10_000_000 + id_ped
        };
        let suc_ori = leer_texto(fila, "suc_origen")
            .parse::<i32>()
            .unwrap_or(suc.id.0 as i32);
        let ori_nom = leer_texto_opcional(fila, "origen_nombre")
            .unwrap_or_else(|| suc.nombre.to_owned());
        let suc_dest = leer_texto(fila, "suc_destino").parse::<i32>().unwrap_or(0);
        let dest_nom = leer_texto(fila, "destino_nombre");

        ped_ids.push(id_ped);
        ped_to_global.insert(id_ped, id_glob);

        out_e.push(EnvioInterfarmaciaCrudo {
            id_envio: id_ped,
            id_envio_global: id_glob,
            fecha_envio: leer_texto(fila, "fecha_envio"),
            fecha_recepcion: None,
            descripcion: leer_texto(fila, "descripcion"),
            suc_origen: suc_ori,
            origen_nombre: ori_nom,
            suc_destino: suc_dest,
            destino_nombre: dest_nom,
            id_estado: 1,
            operador_envio: String::from("Pendiente (F10 sin F12)"),
            operador_recepcion: None,
            origen_fiscal: Some(OrigenFiscalCrudo {
                razon_social: leer_texto(fila, "ori_razon_social"),
                domicilio: leer_texto(fila, "ori_domicilio"),
                ciudad: leer_texto(fila, "ori_ciudad"),
                provincia: leer_texto(fila, "ori_provincia"),
                cod_postal: leer_texto(fila, "ori_cp"),
                telefono: leer_texto(fila, "ori_telefono"),
                cuit: leer_texto(fila, "ori_cuit"),
                iibb: leer_texto(fila, "ori_iibb"),
                condicion_iva: leer_texto(fila, "ori_iva"),
            }),
        });
    }

    if !ped_ids.is_empty() {
        let in_list = ped_ids
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let sql_pl = format!(
            "SELECT \
                pl.IDPedido AS id_ped, \
                IFNULL(pl.Orden, 0) AS orden, \
                IFNULL(pl.IDProducto, 0) AS id_producto, \
                IFNULL(pr.Codebar, '') AS ean, \
                IFNULL(pr.Troquel, '') AS troquel, \
                TRIM(CONCAT(IFNULL(pr.Producto, ''), ' ', IFNULL(pr.Presentacion, ''))) AS producto, \
                IFNULL(l.Nombre, '') AS laboratorio, \
                IFNULL(r.Nombre, '') AS rubro, \
                IFNULL(pl.Cantidad, 0) AS cant_env, \
                IFNULL(pl.Unidades, 0) AS unid_env, \
                IFNULL(pr.UltimoPrecio, 0) AS precio_pvp, \
                IFNULL(NULLIF(pr.costoPPP, 0), IFNULL(pl.UltimoCosto, IFNULL(pr.Costo, 0))) AS costo_ppp, \
                IFNULL(pl.LoteVto, '') AS lote_vto, \
                IFNULL(DATE_FORMAT(pl.LoteFechaVto, '%Y-%m-%d'), '') AS lote_fecha_vto \
             FROM pedidoslineas pl \
             LEFT JOIN productos pr ON pr.IDProducto = pl.IDProducto \
             LEFT JOIN laboratorios l ON l.IDLaboratorio = pr.IDLaboratorio \
             LEFT JOIN rubros r ON r.IDRubro = pr.IDRubro \
             WHERE pl.IDPedido IN ({}) \
             ORDER BY pl.IDPedido, pl.Orden",
            in_list
        );
        if let Ok(pl_rows) = conn.query::<Row, _>(sql_pl) {
            for fila in &pl_rows {
                let id_ped = leer_texto(fila, "id_ped").parse::<u64>().unwrap_or(0);
                let Some(&id_glob) = ped_to_global.get(&id_ped) else {
                    continue;
                };
                out_l.push(LineaInterfarmaciaCruda {
                    id_envio_global: id_glob,
                    orden: leer_texto(fila, "orden").parse::<i32>().unwrap_or(0),
                    id_producto: leer_texto(fila, "id_producto").parse::<u64>().unwrap_or(0),
                    ean: leer_texto(fila, "ean"),
                    troquel: leer_texto(fila, "troquel"),
                    producto: leer_texto(fila, "producto"),
                    laboratorio: leer_texto(fila, "laboratorio"),
                    rubro: leer_texto(fila, "rubro"),
                    cantidad_enviada: leer_decimal(fila, "cant_env"),
                    cantidad_recibida: None,
                    unidades_sueltas_enviadas: leer_texto(fila, "unid_env").parse::<i32>().unwrap_or(0),
                    unidades_sueltas_recibidas: 0,
                    precio_pvp: leer_decimal(fila, "precio_pvp"),
                    costo_ppp: leer_decimal(fila, "costo_ppp"),
                    lote_vto: leer_texto_opcional(fila, "lote_vto"),
                    lote_fecha_vto: leer_texto_opcional(fila, "lote_fecha_vto"),
                });
            }
        }
    }

    (out_e, out_l)
}

/// Descarga en solo lectura los envios interfarmacias y sus lineas desde `onze_center` a partir de `desde_fecha` (`YYYY-MM-DD`),
/// combinando con concurrencia acotada (pool de hasta 10 hilos sobre IPs deduplicadas) los pedidos "Abiertos"
/// (F10 sin F12, `IdEstado = 1`, con >= 1 SKU) desde las sucursales AMBA.
pub fn cargar_interfarmacias_desde_mysql(
    config: &ConfiguracionMysql,
    desde_fecha: &str,
) -> Result<ResultadoInterfarmaciasMysql, ErrorNucleo> {
    let mut envios_ace = Vec::new();
    let mut lineas_ace = Vec::new();
    let mut envios_abiertos = Vec::new();
    let mut lineas_abiertas = Vec::new();

    let sucursales_unicas = deduplicar_sucursales_por_ip(crate::red::SUCURSALES_OFICIALES);
    let siguiente_sucursal = AtomicUsize::new(0);

    let res_ace: Result<(), ErrorNucleo> = std::thread::scope(|s| {
        // Hilo 1: Consulta principal a ACE (onze_center) para estados 9, 10, 11 (AMBA + AMBA<->CBA)
        let h_ace = s.spawn(|| -> Result<(Vec<EnvioInterfarmaciaCrudo>, Vec<LineaInterfarmaciaCruda>), ErrorNucleo> {
            let (mut conn, _) = conectar_mysql_sucursal(config)?;
            let _ = conn.query_drop("SET NAMES utf8mb4");

            let sql_envios = "\
                SELECT \
                    e.IDEnvio AS id_envio, \
                    e.IDEnvioGlobal AS id_envio_global, \
                    TRIM(CONCAT(IFNULL(DATE_FORMAT(e.FechaEnvio, '%Y-%m-%d'), ''), ' ', IFNULL(TIME_FORMAT(e.HoraEnvio, '%H:%i'), '00:00'))) AS fecha_envio, \
                    CASE WHEN e.FechaRecepcion IS NULL THEN '' ELSE TRIM(CONCAT(DATE_FORMAT(e.FechaRecepcion, '%Y-%m-%d'), ' ', IFNULL(TIME_FORMAT(e.HoraRecepcion, '%H:%i'), '00:00'))) END AS fecha_recepcion, \
                    IFNULL(e.Descripcion, '') AS descripcion, \
                    IFNULL(e.SucOrigen, 0) AS suc_origen, \
                    IFNULL(so.NombreFantasia, '') AS origen_nombre, \
                    IFNULL(e.SucDestino, 0) AS suc_destino, \
                    IFNULL(sd.NombreFantasia, '') AS destino_nombre, \
                    IFNULL(e.IDEstado, 9) AS id_estado, \
                    IFNULL(oe.Operador, '') AS operador_envio, \
                    IFNULL(orx.Operador, '') AS operador_recepcion, \
                    IFNULL(em.RazonSocial, '') AS ori_razon_social, \
                    IFNULL(NULLIF(so.Domicilio, ''), IFNULL(em.Domicilio, '')) AS ori_domicilio, \
                    IFNULL(ci.nombre, '') AS ori_ciudad, \
                    IFNULL(pv.nombre, '') AS ori_provincia, \
                    IFNULL(ci.codPostal, '') AS ori_cp, \
                    IFNULL(NULLIF(so.Telefono, ''), IFNULL(em.Telefono, '')) AS ori_telefono, \
                    IFNULL(em.Cuit, '') AS ori_cuit, \
                    IFNULL(em.IngresosBrutos, '') AS ori_iibb, \
                    IFNULL(em.ResponsableIva, '') AS ori_iva \
                FROM envios e \
                LEFT JOIN sucursales so ON so.Sucursal = e.SucOrigen \
                LEFT JOIN empresas em ON em.Empresa = so.Empresa \
                LEFT JOIN ciudades ci ON ci.idCiudad = IFNULL(so.IDCiudad, em.IDCiudad) \
                LEFT JOIN provincias pv ON pv.idProvincia = IFNULL(so.idProvincia, em.IDProvincia) \
                LEFT JOIN sucursales sd ON sd.Sucursal = e.SucDestino \
                LEFT JOIN operadores oe ON oe.IDOperador = e.IDOperador \
                LEFT JOIN operadores orx ON orx.IDOperador = e.IDOperadorRecepcion \
                WHERE e.FechaEnvio >= ? \
                  AND NOT (IFNULL(so.NombreFantasia, '') LIKE 'CBA-%' AND IFNULL(sd.NombreFantasia, '') LIKE 'CBA-%') \
                ORDER BY e.FechaEnvio DESC, e.IDEnvio DESC";

            let filas_envios: Vec<Row> = conn
                .exec(sql_envios, (desde_fecha,))
                .map_err(|_| ErrorNucleo::SinConexion)?;

            let mut envios = Vec::with_capacity(filas_envios.len());
            for fila in &filas_envios {
                let id_envio_global = leer_texto(fila, "id_envio_global").parse::<u64>().unwrap_or(0);
                if id_envio_global == 0 {
                    continue;
                }
                envios.push(EnvioInterfarmaciaCrudo {
                    id_envio: leer_texto(fila, "id_envio").parse::<u64>().unwrap_or(0),
                    id_envio_global,
                    fecha_envio: leer_texto(fila, "fecha_envio"),
                    fecha_recepcion: leer_texto_opcional(fila, "fecha_recepcion"),
                    descripcion: leer_texto(fila, "descripcion"),
                    suc_origen: leer_texto(fila, "suc_origen").parse::<i32>().unwrap_or(0),
                    origen_nombre: leer_texto(fila, "origen_nombre"),
                    suc_destino: leer_texto(fila, "suc_destino").parse::<i32>().unwrap_or(0),
                    destino_nombre: leer_texto(fila, "destino_nombre"),
                    id_estado: leer_texto(fila, "id_estado").parse::<i32>().unwrap_or(9),
                    operador_envio: leer_texto(fila, "operador_envio"),
                    operador_recepcion: leer_texto_opcional(fila, "operador_recepcion"),
                    origen_fiscal: Some(OrigenFiscalCrudo {
                        razon_social: leer_texto(fila, "ori_razon_social"),
                        domicilio: leer_texto(fila, "ori_domicilio"),
                        ciudad: leer_texto(fila, "ori_ciudad"),
                        provincia: leer_texto(fila, "ori_provincia"),
                        cod_postal: leer_texto(fila, "ori_cp"),
                        telefono: leer_texto(fila, "ori_telefono"),
                        cuit: leer_texto(fila, "ori_cuit"),
                        iibb: leer_texto(fila, "ori_iibb"),
                        condicion_iva: leer_texto(fila, "ori_iva"),
                    }),
                });
            }

            let sql_lineas = "\
                SELECT \
                    e.IDEnvioGlobal AS id_envio_global, \
                    IFNULL(el.Orden, 0) AS orden, \
                    IFNULL(el.IDProducto, 0) AS id_producto, \
                    IFNULL(m.codebar, '') AS ean, \
                    IFNULL(m.Troquel, '') AS troquel, \
                    TRIM(CONCAT(IFNULL(m.Producto, ''), ' ', IFNULL(m.Presentaci, ''))) AS producto, \
                    IFNULL(l.Laborato, '') AS laboratorio, \
                    IFNULL(r.Rubro, '') AS rubro, \
                    IFNULL(el.Cantidad, 0) AS cant_env, \
                    el.CantidadRecibida AS cant_rec, \
                    IFNULL(el.Unidades, 0) AS unid_env, \
                    IFNULL(el.UnidadesRecibidas, 0) AS unid_rec, \
                    IFNULL(m.Precio, 0) AS precio_pvp, \
                    IFNULL(el.CostoPPP, 0) AS costo_ppp, \
                    IFNULL(el.LoteVto, '') AS lote_vto, \
                    IFNULL(DATE_FORMAT(el.LoteFechaVto, '%Y-%m-%d'), '') AS lote_fecha_vto \
                FROM envioslineas el \
                JOIN envios e ON e.IDEnvio = el.IDEnvio \
                LEFT JOIN sucursales so ON so.Sucursal = e.SucOrigen \
                LEFT JOIN sucursales sd ON sd.Sucursal = e.SucDestino \
                LEFT JOIN medicamentos m ON m.CodPlex = el.IDProducto \
                LEFT JOIN laboratorios l ON l.CodLab = m.CodLab \
                LEFT JOIN rubros r ON r.CodRubro = m.CodRubro \
                WHERE e.FechaEnvio >= ? \
                  AND NOT (IFNULL(so.NombreFantasia, '') LIKE 'CBA-%' AND IFNULL(sd.NombreFantasia, '') LIKE 'CBA-%') \
                ORDER BY e.IDEnvioGlobal, el.Orden";

            let filas_lineas: Vec<Row> = conn
                .exec(sql_lineas, (desde_fecha,))
                .map_err(|_| ErrorNucleo::SinConexion)?;

            let mut lineas = Vec::with_capacity(filas_lineas.len());
            for fila in &filas_lineas {
                let id_envio_global = leer_texto(fila, "id_envio_global").parse::<u64>().unwrap_or(0);
                if id_envio_global == 0 {
                    continue;
                }
                let cant_rec = match fila.get_opt::<Value, _>("cant_rec") {
                    Some(Ok(Value::NULL)) | None => None,
                    _ => Some(leer_decimal(fila, "cant_rec")),
                };
                lineas.push(LineaInterfarmaciaCruda {
                    id_envio_global,
                    orden: leer_texto(fila, "orden").parse::<i32>().unwrap_or(0),
                    id_producto: leer_texto(fila, "id_producto").parse::<u64>().unwrap_or(0),
                    ean: leer_texto(fila, "ean"),
                    troquel: leer_texto(fila, "troquel"),
                    producto: leer_texto(fila, "producto"),
                    laboratorio: leer_texto(fila, "laboratorio"),
                    rubro: leer_texto(fila, "rubro"),
                    cantidad_enviada: leer_decimal(fila, "cant_env"),
                    cantidad_recibida: cant_rec,
                    unidades_sueltas_enviadas: leer_texto(fila, "unid_env").parse::<i32>().unwrap_or(0),
                    unidades_sueltas_recibidas: leer_texto(fila, "unid_rec").parse::<i32>().unwrap_or(0),
                    precio_pvp: leer_decimal(fila, "precio_pvp"),
                    costo_ppp: leer_decimal(fila, "costo_ppp"),
                    lote_vto: leer_texto_opcional(fila, "lote_vto"),
                    lote_fecha_vto: leer_texto_opcional(fila, "lote_fecha_vto"),
                });
            }

            Ok((envios, lineas))
        });

        // Pool acotado de hasta 10 hilos sobre IPs deduplicadas para consultar pedidos Abiertos (F10 sin F12)
        let num_trabajadores = MAX_HILOS_SUCURSALES_INTERFARMACIAS.min(sucursales_unicas.len());
        let sucursales_ref = sucursales_unicas.as_slice();
        let indice_ref = &siguiente_sucursal;
        let worker_handles: Vec<_> = (0..num_trabajadores)
            .map(|_| {
                s.spawn(move || -> (Vec<EnvioInterfarmaciaCrudo>, Vec<LineaInterfarmaciaCruda>) {
                    let mut out_e = Vec::new();
                    let mut out_l = Vec::new();
                    loop {
                        let idx = indice_ref.fetch_add(1, Ordering::Relaxed);
                        let Some(&suc) = sucursales_ref.get(idx) else {
                            break;
                        };
                        let (eo, lo) = consultar_pedidos_abiertos_sucursal(suc, config, desde_fecha);
                        out_e.extend(eo);
                        out_l.extend(lo);
                    }
                    (out_e, out_l)
                })
            })
            .collect();

        let (ea, la) = h_ace.join().map_err(|_| ErrorNucleo::SinConexion)??;
        envios_ace = ea;
        lineas_ace = la;

        for h in worker_handles {
            if let Ok((eo, lo)) = h.join() {
                envios_abiertos.extend(eo);
                lineas_abiertas.extend(lo);
            }
        }
        Ok(())
    });

    res_ace?;

    // Deduplicar: si un envio ya esta en ACE (confirmado F12), ACE tiene prioridad
    let mut seen_globals: HashSet<u64> = envios_ace.iter().map(|e| e.id_envio_global).collect();
    let mut envios = envios_ace;
    let mut lineas = lineas_ace;

    let mut allowed_open_globals: HashSet<u64> = HashSet::new();
    for e in envios_abiertos {
        if seen_globals.insert(e.id_envio_global) {
            allowed_open_globals.insert(e.id_envio_global);
            envios.push(e);
        }
    }
    for ln in lineas_abiertas {
        if allowed_open_globals.contains(&ln.id_envio_global) {
            lineas.push(ln);
        }
    }

    envios.sort_by(|a, b| b.fecha_envio.cmp(&a.fecha_envio).then(b.id_envio_global.cmp(&a.id_envio_global)));

    Ok(ResultadoInterfarmaciasMysql { envios, lineas })
}

const CONSULTA_IDENTIDAD_SUCURSAL: &str = "\
SELECT IDSucursal AS id_sucursal, siglas AS sigla, NombreFantasia AS nombre \
FROM sucursales \
WHERE IDSucursal = (SELECT Valor FROM config WHERE NameSpace = 'IDSucursal' LIMIT 1) \
LIMIT 1";

const CONSULTA_SKUS_TRAZABLES: &str = "\
SELECT \
    p.IDProducto AS id_producto, \
    IFNULL(p.Troquel, '') AS troquel, \
    IFNULL(p.Codebar, '') AS ean, \
    CONCAT(IFNULL(p.Producto, ''), ' ', IFNULL(p.Presentacion, '')) AS descripcion, \
    IFNULL(l.Nombre, 'S/D') AS laboratorio, \
    IFNULL(r.Nombre, 'S/D') AS rubro, \
    IFNULL(p.UltimoPrecio, 0) AS pvp, \
    IFNULL(p.Costo, 0) AS costo, \
    IFNULL(s.Cantidad, 0) AS stock_plex, \
    IFNULL(ts.SeriesHabilitadas, 0) AS series_habilitadas, \
    IFNULL(ts.SeriesInhabilitadas, 0) AS series_inhabilitadas, \
    IFNULL(ts.SeriesPendientes, 0) AS series_pendientes, \
    IFNULL(ts.SeriesDispensadas, 0) AS series_dispensadas, \
    IFNULL(ts.TotalSeriesHistorico, 0) AS total_series_historico \
FROM productos p \
LEFT JOIN stock s ON s.IDProducto = p.IDProducto \
LEFT JOIN laboratorios l ON l.IDLaboratorio = p.IDLaboratorio \
LEFT JOIN rubros r ON r.IDRubro = p.IDRubro \
LEFT JOIN ( \
    SELECT \
        IDProducto, \
        COUNT(CASE WHEN IdTrazaStockEstado = 3 THEN 1 END) AS SeriesHabilitadas, \
        COUNT(CASE WHEN IdTrazaStockEstado = 2 THEN 1 END) AS SeriesInhabilitadas, \
        COUNT(CASE WHEN IdTrazaStockEstado = 1 THEN 1 END) AS SeriesPendientes, \
        COUNT(CASE WHEN IdTrazaStockEstado = 4 THEN 1 END) AS SeriesDispensadas, \
        COUNT(*) AS TotalSeriesHistorico \
    FROM trazastock \
    GROUP BY IDProducto \
) ts ON ts.IDProducto = p.IDProducto \
WHERE p.trazable = 1 \
  AND (IFNULL(s.Cantidad, 0) > 0 OR IFNULL(ts.SeriesHabilitadas, 0) > 0) \
ORDER BY p.IDProducto ASC";

const CONSULTA_SERIES_HABILITADAS: &str = "\
SELECT \
    ts.IDProducto AS id_producto, \
    IFNULL(ts.serie, '') AS serie, \
    IFNULL(ts.lote, '') AS lote, \
    CAST(ts.vencimiento AS CHAR) AS vencimiento, \
    IFNULL(tse.descripcion, '') AS estado, \
    IFNULL(ts.gtin, '') AS gtin \
FROM trazastock ts \
INNER JOIN productos p ON p.IDProducto = ts.IDProducto \
LEFT JOIN trazastockestado tse ON tse.IdTrazaStockEstado = ts.IdTrazaStockEstado \
WHERE ts.IdTrazaStockEstado = 3 \
  AND p.trazable = 1 \
ORDER BY ts.IDProducto ASC, ts.vencimiento ASC";

const CONSULTA_RECEPCIONES_SERIES: &str = "\
SELECT \
    tm.IdProducto AS id_producto, \
    tm.desde_numero_serial AS serie, \
    IFNULL(tm.cuit_origen, '') AS cuit_origen, \
    IFNULL(tm.n_factura, '') AS n_factura, \
    IFNULL(tm.n_remito, '') AS n_remito, \
    CAST(tm.f_evento AS CHAR) AS f_evento, \
    IFNULL(prov.Nombre, '') AS nombre_proveedor, \
    IFNULL(prov.CUIT, '') AS cuit_proveedor \
FROM trazamovimientos tm \
INNER JOIN trazastock ts \
    ON ts.IDProducto = tm.IdProducto \
   AND ts.serie = tm.desde_numero_serial \
LEFT JOIN proveedores prov \
    ON ((tm.cuit_origen != '' AND tm.cuit_origen != '0' AND prov.CUIT = tm.cuit_origen) \
        OR (tm.gln_origen != '' AND tm.gln_origen != '0' AND prov.gln = tm.gln_origen)) \
WHERE ts.IdTrazaStockEstado = 3 \
  AND (tm.id_evento IN (100, 101, 73, 74, 76) OR (tm.cuit_origen != '' AND tm.cuit_origen != '30526360822')) \
ORDER BY tm.IdMovimiento ASC";

/// Decodifica texto tolerando bases Plex en latin1: intenta UTF-8 y, si falla, mapea cada byte ISO-8859-1.
fn decodificar_texto_plex(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.trim().to_owned(),
        Err(_) => bytes.iter().map(|&b| b as char).collect::<String>().trim().to_owned(),
    }
}

fn leer_texto_plex(fila: &Row, columna: &str) -> String {
    match fila.get_opt::<Value, _>(columna) {
        Some(Ok(Value::Bytes(bytes))) => decodificar_texto_plex(&bytes),
        _ => leer_texto(fila, columna),
    }
}

fn leer_entero(fila: &Row, columna: &str) -> i64 {
    leer_decimal(fila, columna) as i64
}

/// Normaliza fechas Plex (`YYYY-MM-DD[ HH:MM:SS]`, `DD/MM/YYYY`) a `YYYY-MM-DD`; vacias o `0000-00-00` => `None`.
fn normalizar_fecha_iso(texto: &str) -> Option<String> {
    let t = texto.trim();
    let es_digitos = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (anio, mes, dia) = if t.len() >= 10 && t.as_bytes()[4] == b'-' && t.as_bytes()[7] == b'-' {
        (t.get(0..4)?, t.get(5..7)?, t.get(8..10)?)
    } else if t.len() >= 10 && t.as_bytes()[2] == b'/' && t.as_bytes()[5] == b'/' {
        (t.get(6..10)?, t.get(3..5)?, t.get(0..2)?)
    } else {
        return None;
    };
    if !(es_digitos(anio) && es_digitos(mes) && es_digitos(dia)) {
        return None;
    }
    let (m, d): (u32, u32) = (mes.parse().ok()?, dia.parse().ok()?);
    if anio == "0000" || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(format!("{anio}-{mes}-{dia}"))
}

fn valor_o_guion(texto: String) -> String {
    if texto.is_empty() {
        String::from("-")
    } else {
        texto
    }
}

fn abrir_conexion_trazables(
    suc: &InfoSucursal,
    config: &ConfiguracionMysql,
) -> Result<mysql::Conn, String> {
    // Validar IP:puerto literal para evitar resoluciones DNS/NetBIOS lentas
    let addr_str = format!("{}:{}", suc.anfitrion_primario, suc.puerto);
    if addr_str.parse::<std::net::SocketAddr>().is_err() {
        return Err(format!("Anfitrion invalido: {addr_str}"));
    }

    let mut builder = OptsBuilder::new()
        .ip_or_hostname(Some(suc.anfitrion_primario))
        .tcp_port(suc.puerto)
        .user(Some(config.usuario.as_str()))
        .db_name(Some(suc.base_datos))
        .tcp_connect_timeout(Some(Duration::from_secs(4)))
        .read_timeout(Some(Duration::from_secs(20)))
        .write_timeout(Some(Duration::from_secs(5)));
    if let Some(cred) = config.credencial.as_deref() {
        if !cred.trim().is_empty() {
            builder = builder.pass(Some(cred));
        }
    }

    // 1 reintento (igual que el script Python) para tolerar cortes momentaneos de VPN
    let mut ultimo_error = String::new();
    for intento in 0..2 {
        if intento > 0 {
            std::thread::sleep(Duration::from_millis(600));
        }
        match mysql::Conn::new(builder.clone()) {
            Ok(conn) => return Ok(conn),
            Err(err) => {
                let fatal = matches!(clasificar_error_mysql(&err), (_, true));
                ultimo_error = format!("Conexion fallida a {addr_str}: {err}");
                if fatal {
                    break;
                }
            }
        }
    }
    Err(ultimo_error)
}

fn consultar_trazables_sucursal(
    suc: &InfoSucursal,
    config: &ConfiguracionMysql,
) -> Result<(i32, Vec<SkuTrazableCrudo>, Vec<SerieTrazableCruda>), String> {
    let mut conn = abrir_conexion_trazables(suc, config)?;
    // Plex guarda en latin1: pedimos al servidor que convierta a UTF-8 (MySQL 5.1 no soporta utf8mb4)
    let _ = conn.query_drop("SET NAMES utf8");

    // Auto-identificacion de la sucursal (no fatal): NombreFantasia/siglas reales de Plex
    let mut sucursal_id = suc.id.0 as i32;
    let mut sucursal_sigla = suc.codigo.to_owned();
    let mut sucursal_nombre = suc.nombre.to_owned();
    if let Ok(Some(fila)) = conn.query_first::<Row, _>(CONSULTA_IDENTIDAD_SUCURSAL) {
        let id = leer_texto(&fila, "id_sucursal").parse::<i32>().unwrap_or(0);
        if id > 0 {
            sucursal_id = id;
        }
        let sigla = leer_texto_plex(&fila, "sigla");
        if !sigla.is_empty() {
            sucursal_sigla = sigla;
        }
        let nombre = leer_texto_plex(&fila, "nombre");
        if !nombre.is_empty() {
            sucursal_nombre = nombre;
        }
    }

    let filas_skus: Vec<Row> = conn
        .query(CONSULTA_SKUS_TRAZABLES)
        .map_err(|e| format!("Consulta de SKUs trazables fallida: {e}"))?;
    let mut skus = Vec::with_capacity(filas_skus.len());
    for fila in &filas_skus {
        let id_producto = leer_texto(fila, "id_producto").parse::<u64>().unwrap_or(0);
        if id_producto == 0 {
            continue;
        }
        skus.push(SkuTrazableCrudo {
            sucursal_id,
            sucursal_sigla: sucursal_sigla.clone(),
            sucursal_nombre: sucursal_nombre.clone(),
            id_producto,
            troquel: leer_texto_plex(fila, "troquel"),
            ean: leer_texto_plex(fila, "ean"),
            descripcion: leer_texto_plex(fila, "descripcion"),
            laboratorio: leer_texto_plex(fila, "laboratorio"),
            rubro: leer_texto_plex(fila, "rubro"),
            pvp: leer_decimal(fila, "pvp"),
            costo: leer_decimal(fila, "costo"),
            stock_plex: leer_decimal(fila, "stock_plex"),
            series_habilitadas: leer_entero(fila, "series_habilitadas"),
            series_inhabilitadas: leer_entero(fila, "series_inhabilitadas"),
            series_pendientes: leer_entero(fila, "series_pendientes"),
            series_dispensadas: leer_entero(fila, "series_dispensadas"),
            total_series_historico: leer_entero(fila, "total_series_historico"),
        });
    }

    let filas_series: Vec<Row> = conn
        .query(CONSULTA_SERIES_HABILITADAS)
        .map_err(|e| format!("Consulta de series habilitadas fallida: {e}"))?;

    // Enriquecimiento de proveedor/factura/remito (no fatal). Gana el ultimo movimiento (ORDER BY IdMovimiento ASC).
    let mut recepciones: HashMap<(u64, String), Row> = HashMap::new();
    if let Ok(filas_rec) = conn.query::<Row, _>(CONSULTA_RECEPCIONES_SERIES) {
        for fila in filas_rec {
            let id = leer_texto(&fila, "id_producto").parse::<u64>().unwrap_or(0);
            let serie = leer_texto_plex(&fila, "serie");
            recepciones.insert((id, serie), fila);
        }
    }

    let mut series = Vec::with_capacity(filas_series.len());
    for fila in &filas_series {
        let id_producto = leer_texto(fila, "id_producto").parse::<u64>().unwrap_or(0);
        let serie = leer_texto_plex(fila, "serie");
        if id_producto == 0 || serie.is_empty() {
            continue;
        }
        let rec = recepciones.get(&(id_producto, serie.clone()));
        let (proveedor, cuit_proveedor, factura, remito, fecha_recepcion) = match rec {
            Some(r) => {
                let nombre = leer_texto_plex(r, "nombre_proveedor");
                let cuit_prov = leer_texto_plex(r, "cuit_proveedor");
                let cuit = if cuit_prov.is_empty() {
                    leer_texto_plex(r, "cuit_origen")
                } else {
                    cuit_prov
                };
                (
                    if nombre.is_empty() { String::from("S/D") } else { nombre },
                    valor_o_guion(cuit),
                    valor_o_guion(leer_texto_plex(r, "n_factura")),
                    valor_o_guion(leer_texto_plex(r, "n_remito")),
                    normalizar_fecha_iso(&leer_texto(r, "f_evento")),
                )
            }
            None => (
                String::from("S/D"),
                String::from("-"),
                String::from("-"),
                String::from("-"),
                None,
            ),
        };
        series.push(SerieTrazableCruda {
            sucursal_id,
            id_producto,
            serie,
            lote: leer_texto_plex(fila, "lote"),
            vencimiento: normalizar_fecha_iso(&leer_texto(fila, "vencimiento")),
            estado: leer_texto_plex(fila, "estado"),
            gtin: leer_texto_plex(fila, "gtin"),
            proveedor,
            cuit_proveedor,
            factura,
            remito,
            fecha_recepcion,
        });
    }

    Ok((sucursal_id, skus, series))
}

/// Conserva la primera aparicion de cada `(sucursal_id, id_producto)` y `(sucursal_id, id_producto, serie)`.
fn deduplicar_trazables_por_clave(resultado: &mut ResultadoTrazablesMysql) {
    let mut skus_vistos: HashSet<(i32, u64)> = HashSet::with_capacity(resultado.skus.len());
    resultado
        .skus
        .retain(|k| skus_vistos.insert((k.sucursal_id, k.id_producto)));
    let mut series_vistas: HashSet<(i32, u64, String)> = HashSet::with_capacity(resultado.series.len());
    resultado
        .series
        .retain(|x| series_vistas.insert((x.sucursal_id, x.id_producto, x.serie.clone())));
}

/// Filtra el padron oficial por `sucursal_ids` (si se indica) y deduplica por IP:puerto (excluye ADM).
fn seleccionar_sucursales_trazables(
    sucursales: &[InfoSucursal],
    sucursal_ids: Option<&[i32]>,
) -> Vec<InfoSucursal> {
    let filtradas: Vec<InfoSucursal> = match sucursal_ids {
        Some(ids) => sucursales
            .iter()
            .filter(|s| ids.contains(&(s.id.0 as i32)))
            .copied()
            .collect(),
        None => sucursales.to_vec(),
    };
    deduplicar_sucursales_por_ip(&filtradas)
        .into_iter()
        .copied()
        .collect()
}

/// Descarga en solo lectura los productos trazables (SKU + series habilitadas) de cada sucursal Plex
/// con concurrencia acotada (pool de hasta 10 hilos sobre IPs deduplicadas). `sucursal_ids = None` => todas.
/// Una sucursal caida no interrumpe al resto: se informa en `sucursales_error`.
pub fn cargar_trazables_desde_mysql(
    config: &ConfiguracionMysql,
    sucursal_ids: Option<&[i32]>,
) -> Result<ResultadoTrazablesMysql, ErrorNucleo> {
    let sucursales = seleccionar_sucursales_trazables(crate::red::SUCURSALES_OFICIALES, sucursal_ids);
    let siguiente_sucursal = AtomicUsize::new(0);

    let mut resultado = ResultadoTrazablesMysql {
        skus: Vec::new(),
        series: Vec::new(),
        sucursales_ok: Vec::new(),
        sucursales_error: Vec::new(),
    };

    std::thread::scope(|s| {
        let num_trabajadores = MAX_HILOS_SUCURSALES_INTERFARMACIAS.min(sucursales.len());
        let sucursales_ref = sucursales.as_slice();
        let indice_ref = &siguiente_sucursal;
        let handles: Vec<_> = (0..num_trabajadores)
            .map(|_| {
                s.spawn(move || -> ResultadoTrazablesMysql {
                    let mut parcial = ResultadoTrazablesMysql {
                        skus: Vec::new(),
                        series: Vec::new(),
                        sucursales_ok: Vec::new(),
                        sucursales_error: Vec::new(),
                    };
                    loop {
                        let idx = indice_ref.fetch_add(1, Ordering::Relaxed);
                        let Some(suc) = sucursales_ref.get(idx) else {
                            break;
                        };
                        match consultar_trazables_sucursal(suc, config) {
                            Ok((id, skus, series)) => {
                                parcial.sucursales_ok.push(id);
                                parcial.skus.extend(skus);
                                parcial.series.extend(series);
                            }
                            Err(error) => parcial.sucursales_error.push(SucursalTrazableError {
                                sucursal_id: suc.id.0 as i32,
                                sucursal_nombre: suc.nombre.to_owned(),
                                error,
                            }),
                        }
                    }
                    parcial
                })
            })
            .collect();

        for h in handles {
            if let Ok(parcial) = h.join() {
                resultado.skus.extend(parcial.skus);
                resultado.series.extend(parcial.series);
                resultado.sucursales_ok.extend(parcial.sucursales_ok);
                resultado.sucursales_error.extend(parcial.sucursales_error);
            }
        }
    });

    // Deduplicar por PK de Supabase: series repetidas en trazastock o dos IPs que reportan la misma IDSucursal
    deduplicar_trazables_por_clave(&mut resultado);
    resultado.sucursales_ok.sort_unstable();
    resultado.sucursales_ok.dedup();
    resultado.sucursales_error.sort_by_key(|e| e.sucursal_id);

    Ok(resultado)
}

/// Impacta el lote de ajuste sobre las 5 tablas de Plex verificando idempotencia previa por huella.
pub fn ejecutar_lote_ajuste_mysql(
    config: &ConfiguracionMysql,
    operador_id: i64,
    operador_nombre: &str,
    lote: &LoteAjusteLocal,
) -> Result<ResultadoAjusteLocal, ErrorNucleo> {
    let (mut conn, anfitrion_conectado) = conectar_mysql_sucursal(config)?;

    let patron_huella = format!("%[ID:{}]%", lote.huella_idempotencia);
    let previas: Vec<(u64, Option<u64>, u8, String)> = conn
        .exec(
            "SELECT IDOperacion, IDGlobal, idMotivoOpStock, IFNULL(Observacion, '') \
             FROM stock_operaciones \
             WHERE Observacion LIKE ? \
             ORDER BY IDOperacion DESC \
             LIMIT 20",
            (&patron_huella,),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;

    let mut id_op_baja = None;
    let mut id_glob_baja = None;
    let mut id_op_alta = None;
    let mut id_glob_alta = None;
    let mut ya_existia = false;

    for (op_id, global_opt, motivo_num, observacion) in previas {
        if !contiene_huella_idempotencia(&observacion, &lote.id_idempotencia) {
            continue;
        }
        let global_resuelto =
            global_opt.unwrap_or_else(|| calcular_id_global(lote.sucursal_id, op_id));
        if motivo_num == MotivoAjusteLocal::BajaFaltante.codigo_plex() && id_op_baja.is_none() {
            id_op_baja = Some(op_id);
            id_glob_baja = Some(global_resuelto);
            ya_existia = true;
        } else if motivo_num == MotivoAjusteLocal::AltaSobrante.codigo_plex()
            && id_op_alta.is_none()
        {
            id_op_alta = Some(op_id);
            id_glob_alta = Some(global_resuelto);
            ya_existia = true;
        }
    }

    if !lote.bajas.is_empty() && id_op_baja.is_none() {
        let (op_id, glob_id) = aplicar_grupo_ajuste_mysql(
            &mut conn,
            lote.sucursal_id,
            operador_id,
            operador_nombre,
            MotivoAjusteLocal::BajaFaltante,
            &lote.observacion,
            &lote.bajas,
        )?;
        id_op_baja = Some(op_id);
        id_glob_baja = Some(glob_id);
    }

    if !lote.altas.is_empty() && id_op_alta.is_none() {
        let (op_id, glob_id) = aplicar_grupo_ajuste_mysql(
            &mut conn,
            lote.sucursal_id,
            operador_id,
            operador_nombre,
            MotivoAjusteLocal::AltaSobrante,
            &lote.observacion,
            &lote.altas,
        )?;
        id_op_alta = Some(op_id);
        id_glob_alta = Some(glob_id);
    }

    Ok(ResultadoAjusteLocal {
        id_operacion_baja: id_op_baja,
        id_operacion_alta: id_op_alta,
        id_global_baja: id_glob_baja,
        id_global_alta: id_glob_alta,
        total_bajas: lote.bajas.len(),
        total_altas: lote.altas.len(),
        anfitrion_conectado,
        ya_existia_idempotente: ya_existia,
    })
}

/// Parsea el arreglo JSON opcional de `producto_id` suspendidos y filtra entradas vacias.
pub fn parsear_productos_suspendidos(json: Option<&str>) -> Result<Vec<String>, ErrorNucleo> {
    let Some(crudo) = json else {
        return Ok(Vec::new());
    };
    let limpio = crudo.trim();
    if limpio.is_empty() {
        return Ok(Vec::new());
    }
    if !limpio.starts_with('[') || !limpio.ends_with(']') {
        return Err(ErrorNucleo::IntegridadInvalida);
    }

    let interior = limpio[1..limpio.len() - 1].trim();
    if interior.is_empty() {
        return Ok(Vec::new());
    }

    let mut productos = Vec::new();
    let bytes = interior.as_bytes();
    let mut pos = 0;

    loop {
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() || bytes[pos] != b'"' {
            return Err(ErrorNucleo::IntegridadInvalida);
        }

        let (valor, siguiente) = parsear_cadena_json(&interior[pos..])?;
        pos += siguiente;

        let valor_limpio = valor.trim();
        if !valor_limpio.is_empty() {
            productos.push(valor_limpio.to_owned());
        }

        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        if bytes[pos] != b',' {
            return Err(ErrorNucleo::IntegridadInvalida);
        }
        pos += 1;
    }

    Ok(productos)
}

fn parsear_cadena_json(entrada: &str) -> Result<(String, usize), ErrorNucleo> {
    let mut chars = entrada.char_indices();
    let Some((_, '"')) = chars.next() else {
        return Err(ErrorNucleo::IntegridadInvalida);
    };

    let mut salida = String::new();
    while let Some((idx, ch)) = chars.next() {
        match ch {
            '"' => return Ok((salida, idx + 1)),
            '\\' => {
                let Some((_, esc)) = chars.next() else {
                    return Err(ErrorNucleo::IntegridadInvalida);
                };
                match esc {
                    '"' => salida.push('"'),
                    '\\' => salida.push('\\'),
                    '/' => salida.push('/'),
                    'b' => salida.push('\u{0008}'),
                    'f' => salida.push('\u{000C}'),
                    'n' => salida.push('\n'),
                    'r' => salida.push('\r'),
                    't' => salida.push('\t'),
                    'u' => {
                        let mut hex = String::with_capacity(4);
                        for _ in 0..4 {
                            let Some((_, h)) = chars.next() else {
                                return Err(ErrorNucleo::IntegridadInvalida);
                            };
                            hex.push(h);
                        }
                        let codigo = u32::from_str_radix(&hex, 16)
                            .map_err(|_| ErrorNucleo::IntegridadInvalida)?;
                        let decodificado =
                            char::from_u32(codigo).ok_or(ErrorNucleo::IntegridadInvalida)?;
                        salida.push(decodificado);
                    }
                    _ => return Err(ErrorNucleo::IntegridadInvalida),
                }
            }
            c if c.is_control() => return Err(ErrorNucleo::IntegridadInvalida),
            c => salida.push(c),
        }
    }

    Err(ErrorNucleo::IntegridadInvalida)
}

/// Restaura `trazable = 1` en MySQL para los productos suspendidos durante un ajuste interrumpido.
pub fn restaurar_trazables_mysql(
    conn: &mut mysql::Conn,
    producto_ids: &[String],
) -> Result<usize, ErrorNucleo> {
    let mut restaurados = 0usize;
    for producto_id in producto_ids {
        let id_limpio = producto_id.trim();
        if id_limpio.is_empty() {
            continue;
        }
        conn.exec_drop(
            "UPDATE productos SET trazable = 1 WHERE IDProducto = ?",
            (id_limpio,),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;
        let afectadas = usize::try_from(conn.affected_rows()).unwrap_or(usize::MAX);
        restaurados = restaurados.saturating_add(afectadas);
    }
    Ok(restaurados)
}

/// Consulta en MySQL si ya existe una operacion estampada con la huella `[ID:<id_idempotencia>]`.
pub fn verificar_ajuste_aplicado_mysql(
    conn: &mut mysql::Conn,
    id_idempotencia: &str,
) -> Result<Option<u64>, ErrorNucleo> {
    let huella = extraer_huella_idempotencia(id_idempotencia);
    if huella.is_empty() {
        return Err(ErrorNucleo::IntegridadInvalida);
    }
    let patron = format!("%[ID:{}]%", huella);
    let id_operacion: Option<u64> = conn
        .exec_first(
            "SELECT IDOperacion FROM stock_operaciones WHERE Observacion LIKE ? LIMIT 1",
            (&patron,),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;
    Ok(id_operacion)
}

fn aplicar_grupo_ajuste_mysql(
    conn: &mut PooledConn,
    sucursal_id: SucursalId,
    operador_id: i64,
    operador_nombre: &str,
    motivo: MotivoAjusteLocal,
    observacion: &str,
    renglones: &[RenglonAjusteLocal],
) -> Result<(u64, u64), ErrorNucleo> {
    let mut tx = conn
        .start_transaction(TxOpts::default())
        .map_err(|_| ErrorNucleo::SinConexion)?;

    // 1. Cabecera en `stock_operaciones` y estampado de `IDGlobal`.
    tx.exec_drop(
        "INSERT INTO stock_operaciones (FechaHora, IdUsuario, idMotivoOpStock, Observacion) \
         VALUES (NOW(), ?, ?, ?)",
        (operador_id, motivo.codigo_plex(), observacion),
    )
    .map_err(|_| ErrorNucleo::SinConexion)?;

    let id_operacion = tx.last_insert_id().ok_or(ErrorNucleo::SinConexion)?;
    let id_global = calcular_id_global(sucursal_id, id_operacion);

    tx.exec_drop(
        "UPDATE stock_operaciones SET IDGlobal = ? WHERE IDOperacion = ?",
        (id_global, id_operacion),
    )
    .map_err(|_| ErrorNucleo::SinConexion)?;

    let sesion_log = format!("usr={};dll=Stock;ver=12.4.2.1", operador_nombre.trim());

    // Orden deterministico para reducir riesgo de deadlocks en `SELECT ... FOR UPDATE`.
    let mut renglones_ordenados: Vec<&RenglonAjusteLocal> = renglones.iter().collect();
    renglones_ordenados.sort_by(|a, b| {
        let a_pid = a
            .producto_id
            .as_deref()
            .and_then(|s| s.trim().parse::<i64>().ok());
        let b_pid = b
            .producto_id
            .as_deref()
            .and_then(|s| s.trim().parse::<i64>().ok());
        a_pid
            .cmp(&b_pid)
            .then_with(|| a.producto_id.cmp(&b.producto_id))
            .then_with(|| a.codigo.cmp(&b.codigo))
    });

    for renglon in renglones_ordenados {
        let producto_row: Option<(i64, f64, f64, f64)> = if let Some(pid_num) = renglon
            .producto_id
            .as_deref()
            .and_then(|s| s.trim().parse::<i64>().ok())
        {
            tx.exec_first(
                "SELECT IDProducto, IFNULL(Costo, 0), IFNULL(UltimoCosto, 0), IFNULL(UltimoPrecio, 0) \
                 FROM productos WHERE IDProducto = ? LIMIT 1",
                (pid_num,),
            )
            .map_err(|_| ErrorNucleo::SinConexion)?
        } else {
            tx.exec_first(
                "SELECT IDProducto, IFNULL(Costo, 0), IFNULL(UltimoCosto, 0), IFNULL(UltimoPrecio, 0) \
                 FROM productos WHERE Codebar = ? LIMIT 1",
                (&renglon.codigo,),
            )
            .map_err(|_| ErrorNucleo::SinConexion)?
        };

        let Some((prod_id, costo, ultimo_costo, precio)) = producto_row else {
            continue;
        };

        let magnitud = renglon.cantidad;
        let delta = match motivo {
            MotivoAjusteLocal::BajaFaltante => -magnitud,
            MotivoAjusteLocal::AltaSobrante => magnitud,
        };

        // 2. Detalle en `stock_operaciones_detalle`.
        tx.exec_drop(
            "INSERT INTO stock_operaciones_detalle \
             (IDOperacion, IDProducto, NroLote, FechaVencimiento, Serie, Cantidad, Unidades, UnidadesProducto, Costo, UltimoCosto, Precio) \
             VALUES (?, ?, '', NULL, '', ?, 0, 1, ?, ?, ?)",
            (id_operacion, prod_id, magnitud, costo, ultimo_costo, precio),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;

        // 3. Actualizacion transaccional en `stock`.
        let stock_actual: Option<f64> = tx
            .exec_first(
                "SELECT Cantidad FROM stock WHERE IDProducto = ? FOR UPDATE",
                (prod_id,),
            )
            .map_err(|_| ErrorNucleo::SinConexion)?;

        let nuevo_stock = if let Some(actual) = stock_actual {
            tx.exec_drop(
                "UPDATE stock SET Cantidad = Cantidad + ? WHERE IDProducto = ?",
                (delta, prod_id),
            )
            .map_err(|_| ErrorNucleo::SinConexion)?;
            actual + delta
        } else {
            tx.exec_drop(
                "INSERT INTO stock (IDProducto, Cantidad, Unidades, Minimo, maximo, seguridad) \
                 VALUES (?, ?, 0, 0, 0, 0)",
                (prod_id, delta),
            )
            .map_err(|_| ErrorNucleo::SinConexion)?;
            delta
        };

        // 4. Registro de movimiento en `stockmovimientos`.
        tx.exec_drop(
            "INSERT INTO stockmovimientos \
             (IDProducto, IDUsuario, Fecha, Hora, TipoMovimiento, Cantidad, Unidades, Referencia, IDOperacionStock) \
             VALUES (?, ?, CURDATE(), CURTIME(), 'E', ?, 0, ?, ?)",
            (
                prod_id,
                operador_id,
                delta,
                motivo.referencia_movimiento(),
                id_operacion,
            ),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;

        // 5. Auditoria en `log_stock` usando el nuevo stock ya bloqueado en memoria.
        tx.exec_drop(
            "INSERT INTO log_stock (IDProducto, Cantidad, Unidades, Minimo, Log_Session, Log_Date, Log_Type) \
             VALUES (?, ?, 0, 0, ?, NOW(), 'UPDATE')",
            (prod_id, nuevo_stock, &sesion_log),
        )
        .map_err(|_| ErrorNucleo::SinConexion)?;
    }

    tx.commit().map_err(|_| ErrorNucleo::SinConexion)?;
    Ok((id_operacion, id_global))
}

fn mapear_fila_padron(
    fila: &Row,
    sucursal_id: SucursalId,
    actualizado_en: &str,
) -> Option<ArticuloPadron> {
    let id_producto = leer_texto(fila, "id_producto");
    let ean_principal = leer_texto(fila, "ean");
    if id_producto.is_empty() && ean_principal.is_empty() {
        return None;
    }

    let producto_id = if id_producto.is_empty() {
        ean_principal.clone()
    } else {
        id_producto
    };
    let ean_efectivo = if ean_principal.is_empty() {
        producto_id.clone()
    } else {
        ean_principal
    };

    let descripcion_cruda = leer_texto(fila, "producto");
    let descripcion = if descripcion_cruda.is_empty() {
        String::from("Sin Nombre")
    } else {
        descripcion_cruda
    };

    let troquel = leer_texto_opcional(fila, "troquel").filter(|t| t != "0");
    let existencia = leer_decimal(fila, "stock");
    let costo = leer_decimal(fila, "costo");
    let precio = leer_decimal(fila, "precio");

    let visible_txt = leer_texto(fila, "visible");
    let oculto = visible_txt == "0" || visible_txt.eq_ignore_ascii_case("false");

    let trazable_txt = leer_texto(fila, "trazable");
    let trazable = trazable_txt == "1" || trazable_txt.eq_ignore_ascii_case("true");

    let gtin = leer_texto_opcional(fila, "gtin").filter(|g| g != "0");
    let laboratorio = leer_texto_opcional(fila, "Laboratorio");
    let rubro = leer_texto_opcional(fila, "Rubro");
    let subrubro = leer_texto_opcional(fila, "SubRubro");
    let padre_id = leer_texto_opcional(fila, "id_producto_padre").filter(|p| p != "0");
    let unidades_raw = leer_decimal(fila, "unidades_padre");
    let unidades_padre = if unidades_raw.is_finite() && unidades_raw > 1.0 {
        unidades_raw.round() as i64
    } else {
        1
    };

    let mut codigos_barra = Vec::new();
    let mut vistos = HashSet::new();
    if vistos.insert(ean_efectivo.clone()) {
        codigos_barra.push(CodigoBarra {
            codigo: ean_efectivo,
            es_principal: true,
        });
    }

    let alternativos = leer_texto(fila, "CodigosBarraAlternativos");
    for parte in alternativos.split(',') {
        let limpio = parte.trim();
        if !limpio.is_empty() && vistos.insert(limpio.to_owned()) {
            codigos_barra.push(CodigoBarra {
                codigo: limpio.to_owned(),
                es_principal: false,
            });
        }
    }

    Some(ArticuloPadron {
        producto_id,
        sucursal_id,
        troquel,
        descripcion,
        laboratorio,
        rubro,
        subrubro,
        existencia,
        costo,
        precio,
        oculto,
        trazable,
        gtin,
        padre_id,
        unidades_padre,
        actualizado_en: actualizado_en.to_owned(),
        codigos_barra,
    })
}

fn leer_texto(fila: &Row, columna: &str) -> String {
    match fila.get_opt::<Value, _>(columna) {
        Some(Ok(Value::Bytes(bytes))) => String::from_utf8_lossy(&bytes).trim().to_owned(),
        Some(Ok(Value::Int(n))) => n.to_string(),
        Some(Ok(Value::UInt(n))) => n.to_string(),
        Some(Ok(Value::Float(f))) => f.to_string(),
        Some(Ok(Value::Double(d))) => d.to_string(),
        _ => String::new(),
    }
}

fn leer_texto_opcional(fila: &Row, columna: &str) -> Option<String> {
    let texto = leer_texto(fila, columna);
    if texto.is_empty() {
        None
    } else {
        Some(texto)
    }
}

fn leer_decimal(fila: &Row, columna: &str) -> f64 {
    match fila.get_opt::<Value, _>(columna) {
        Some(Ok(Value::Float(f))) => f64::from(f),
        Some(Ok(Value::Double(d))) => d,
        Some(Ok(Value::Int(n))) => n as f64,
        Some(Ok(Value::UInt(n))) => n as f64,
        Some(Ok(Value::Bytes(bytes))) => String::from_utf8_lossy(&bytes)
            .trim()
            .replace(',', ".")
            .parse::<f64>()
            .unwrap_or(0.0),
        _ => 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sesion_activa() -> EstadoTerminalLocal {
        EstadoTerminalLocal {
            en_ejecucion: true,
            sesion_iniciada: true,
            operador: Some(String::from("GCOZ")),
            pantalla: Some(String::from("Plex 25 Activo")),
            pid: Some(4321),
            terminal: Some(String::from("168")),
        }
    }

    fn renglon_muestra(motivo: MotivoAjusteLocal, cantidad: f64) -> RenglonAjusteLocal {
        RenglonAjusteLocal {
            producto_id: Some(String::from("10500")),
            codigo: String::from("7790001000012"),
            cantidad,
            motivo,
        }
    }

    #[test]
    fn calcular_id_global_combina_sucursal_y_operacion() {
        assert_eq!(calcular_id_global(SucursalId(4), 125), 40_000_125);
        assert_eq!(calcular_id_global(SucursalId(17), 1), 170_000_001);
        assert_eq!(calcular_id_global(SucursalId(108), 999_999), 1_080_999_999);
    }

    #[test]
    fn estampar_y_verificar_huella_idempotencia() {
        let id_uuid = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
        let obs = estampar_observacion_idempotente("INVENTARIO CICLICO", id_uuid);
        assert_eq!(obs, "INVENTARIO CICLICO [ID:a1b2c3d4]");
        assert!(contiene_huella_idempotencia(&obs, id_uuid));
        assert!(contiene_huella_idempotencia(
            "INVENTARIO CICLICO [ID:A1B2C3D4]",
            id_uuid
        ));
        assert!(!contiene_huella_idempotencia(
            "INVENTARIO CICLICO [ID:ffffffff]",
            id_uuid
        ));
        assert!(!contiene_huella_idempotencia("INVENTARIO CICLICO", "---"));

        // Re-estampar la misma huella es idempotente y no duplica la etiqueta.
        assert_eq!(estampar_observacion_idempotente(&obs, id_uuid), obs);
    }

    #[test]
    fn consulta_padron_incluye_configuracion_y_padre_hijo() {
        assert_eq!(
            CONFIG_SESSION_GROUP_CONCAT,
            "SET SESSION group_concat_max_len = 65535;"
        );

        let activos = consulta_padron_sucursal(false);
        assert!(activos.contains("LEFT JOIN productos PP ON PP.IDProducto = P.IdProductoPadre"));
        assert!(activos.contains("GROUP_CONCAT(DISTINCT PC.codebar"));
        assert!(activos.contains("P.Activo = 'S'"));
        assert!(activos.contains("P.visible = 1"));

        let todos = consulta_padron_sucursal(true);
        assert!(todos.contains("LEFT JOIN productos PP ON PP.IDProducto = P.IdProductoPadre"));
        assert!(!todos.contains("P.visible = 1"));
    }

    #[test]
    fn construir_lote_ajuste_rechaza_terminal_bloqueada_o_sin_sesion() {
        let renglones = [renglon_muestra(MotivoAjusteLocal::BajaFaltante, 2.0)];

        let bloqueada = EstadoTerminalLocal {
            en_ejecucion: true,
            sesion_iniciada: false,
            operador: None,
            pantalla: Some(String::from("Pase su credencial por el lector...")),
            pid: Some(4321),
            terminal: Some(String::from("168")),
        };
        assert!(matches!(
            construir_lote_ajuste(
                SucursalId(17),
                "a1b2c3d4-1111-2222-3333-444455556666",
                &renglones,
                &bloqueada
            ),
            Err(ErrorNucleo::NoAutorizado)
        ));

        let apagada = EstadoTerminalLocal {
            en_ejecucion: false,
            sesion_iniciada: false,
            operador: None,
            pantalla: None,
            pid: None,
            terminal: None,
        };
        assert!(matches!(
            construir_lote_ajuste(
                SucursalId(17),
                "a1b2c3d4-1111-2222-3333-444455556666",
                &renglones,
                &apagada
            ),
            Err(ErrorNucleo::NoAutorizado)
        ));
    }

    #[test]
    fn construir_lote_ajuste_valida_cantidades_finitas_y_separa_bajas_y_altas() {
        let sesion = sesion_activa();
        let id_idem = "9f8e7d6c-5555-4444-3333-222211110000";

        for invalida in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let malos = [renglon_muestra(MotivoAjusteLocal::AltaSobrante, invalida)];
            assert!(matches!(
                construir_lote_ajuste(SucursalId(4), id_idem, &malos, &sesion),
                Err(ErrorNucleo::IntegridadInvalida)
            ));
        }

        assert!(matches!(
            construir_lote_ajuste(SucursalId(4), id_idem, &[], &sesion),
            Err(ErrorNucleo::IntegridadInvalida)
        ));

        let validos = [
            renglon_muestra(MotivoAjusteLocal::BajaFaltante, 3.0),
            RenglonAjusteLocal {
                producto_id: Some(String::from("20800")),
                codigo: String::from("7790001000099"),
                cantidad: 5.0,
                motivo: MotivoAjusteLocal::AltaSobrante,
            },
        ];

        let lote = construir_lote_ajuste(SucursalId(4), id_idem, &validos, &sesion)
            .expect("lote valido con sesion iniciada");
        assert_eq!(lote.sucursal_id, SucursalId(4));
        assert_eq!(lote.huella_idempotencia, "9f8e7d6c");
        assert_eq!(lote.observacion, "INVENTARIO CICLICO [ID:9f8e7d6c]");
        assert_eq!(lote.bajas.len(), 1);
        assert_eq!(lote.altas.len(), 1);
        assert_eq!(lote.total_renglones(), 2);
        assert_eq!(MotivoAjusteLocal::BajaFaltante.codigo_plex(), 1);
        assert_eq!(MotivoAjusteLocal::AltaSobrante.codigo_plex(), 9);
    }

    #[test]
    fn parsear_productos_suspendidos_filtra_vacios_y_rechaza_json_invalido() {
        assert_eq!(
            parsear_productos_suspendidos(None).expect("none"),
            Vec::<String>::new()
        );
        assert_eq!(
            parsear_productos_suspendidos(Some("  ")).expect("vacio"),
            Vec::<String>::new()
        );
        assert_eq!(
            parsear_productos_suspendidos(Some("[]")).expect("arreglo vacio"),
            Vec::<String>::new()
        );
        assert_eq!(
            parsear_productos_suspendidos(Some(r#"["10500", "", "  ", "20800"]"#))
                .expect("lista valida"),
            vec![String::from("10500"), String::from("20800")]
        );

        for invalido in ["{}", r#"["10500", 123]"#, r#"["10500""#, r#"["10500",]"#] {
            assert!(matches!(
                parsear_productos_suspendidos(Some(invalido)),
                Err(ErrorNucleo::IntegridadInvalida)
            ));
        }
    }

    #[test]
    fn deduplicar_sucursales_excluye_adm_y_evita_ips_duplicadas() {
        let unicas = deduplicar_sucursales_por_ip(crate::red::SUCURSALES_OFICIALES);
        // 77 sucursales - S01 (ADM) - 3 IPs repetidas (10.0.50/51/52.10) = 73 anfitriones unicos.
        assert_eq!(unicas.len(), 73);
        assert!(unicas.iter().all(|s| s.id.0 != 1));

        let mut pares = HashSet::new();
        for suc in &unicas {
            assert!(
                pares.insert((suc.anfitrion_primario, suc.puerto)),
                "IP duplicada tras deduplicacion: {}:{}",
                suc.anfitrion_primario,
                suc.puerto
            );
        }
    }

    #[test]
    fn pool_opts_mysql_respeta_restricciones_acotadas() {
        let opts = construir_pool_opts_mysql();
        assert_eq!(opts.constraints().min(), 0);
        assert_eq!(opts.constraints().max(), MAX_CONEXIONES_POOL_POR_HOST);
        assert_eq!(espera_mysql_acotada_ms(0), 5_000);
        assert_eq!(espera_mysql_acotada_ms(500), 3_000);
        assert_eq!(espera_mysql_acotada_ms(8_000), 8_000);
        assert_eq!(espera_mysql_acotada_ms(60_000), 15_000);
    }

    #[test]
    fn trazables_normaliza_fechas_y_decodifica_latin1() {
        assert_eq!(normalizar_fecha_iso("2027-05-31"), Some(String::from("2027-05-31")));
        assert_eq!(normalizar_fecha_iso("2027-05-31 00:00:00"), Some(String::from("2027-05-31")));
        assert_eq!(normalizar_fecha_iso("31/05/2027"), Some(String::from("2027-05-31")));
        assert_eq!(normalizar_fecha_iso("0000-00-00"), None);
        assert_eq!(normalizar_fecha_iso(""), None);
        assert_eq!(normalizar_fecha_iso("-"), None);
        assert_eq!(normalizar_fecha_iso("2027-13-01"), None);

        // "ÑANDÚ" en ISO-8859-1 (bytes invalidos como UTF-8) y en UTF-8
        assert_eq!(decodificar_texto_plex(&[0xD1, b'A', b'N', b'D', 0xDA, b' ']), "ÑANDÚ");
        assert_eq!(decodificar_texto_plex("ÑANDÚ".as_bytes()), "ÑANDÚ");
    }

    #[test]
    fn trazables_filtra_sucursales_y_deduplica_claves() {
        let todas = seleccionar_sucursales_trazables(crate::red::SUCURSALES_OFICIALES, None);
        assert_eq!(todas.len(), 73);

        let filtradas = seleccionar_sucursales_trazables(crate::red::SUCURSALES_OFICIALES, Some(&[1, 2, 4, 9999]));
        let ids: Vec<i32> = filtradas.iter().map(|s| s.id.0 as i32).collect();
        assert_eq!(ids, vec![2, 4]);

        let sku = SkuTrazableCrudo {
            sucursal_id: 2,
            sucursal_sigla: String::from("S02"),
            sucursal_nombre: String::from("PARQUE PATRICIOS"),
            id_producto: 10,
            troquel: String::new(),
            ean: String::new(),
            descripcion: String::new(),
            laboratorio: String::from("S/D"),
            rubro: String::from("S/D"),
            pvp: 0.0,
            costo: 0.0,
            stock_plex: 1.0,
            series_habilitadas: 1,
            series_inhabilitadas: 0,
            series_pendientes: 0,
            series_dispensadas: 0,
            total_series_historico: 1,
        };
        let serie = SerieTrazableCruda {
            sucursal_id: 2,
            id_producto: 10,
            serie: String::from("ABC"),
            lote: String::new(),
            vencimiento: None,
            estado: String::new(),
            gtin: String::new(),
            proveedor: String::from("S/D"),
            cuit_proveedor: String::from("-"),
            factura: String::from("-"),
            remito: String::from("-"),
            fecha_recepcion: None,
        };
        let mut otra_serie = serie.clone();
        otra_serie.serie = String::from("XYZ");
        let mut resultado = ResultadoTrazablesMysql {
            skus: vec![sku.clone(), sku],
            series: vec![serie.clone(), serie, otra_serie],
            sucursales_ok: vec![2],
            sucursales_error: Vec::new(),
        };
        deduplicar_trazables_por_clave(&mut resultado);
        assert_eq!(resultado.skus.len(), 1);
        assert_eq!(resultado.series.len(), 2);
    }
}
