import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { Download01 as Download, Plus } from "@untitledui/icons";
import { HugeiconsIcon } from "@hugeicons/react";
import PrinterIcon from "@hugeicons/core-free-icons/PrinterIcon";
import { Elevated } from "@/lib/elevated";
import { spring } from "@/lib/springs";
import { typeClass } from "@/lib/size-context";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
import { RadioGroup, RadioItem } from "@/components/ui/radio-group";
import {
  fetchSucursalFiscal,
  type InterfarmaciaRow,
  type SucursalFiscalDbRow,
} from "@/services/interfarmaciasService";

const PLEX_LOGO_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAFkAAAAaCAYAAADcx/BtAAAKZUlEQVR4nOWZCZCUxRXHf/2d880se7DLISTIJSKIeGBKuRQEERATLZRYCmRVIuCJR0xUglQRcVeDRkVSxggiCCi4KhghiIgipWjElCEgeHDLnV12Wdndma9T3d/MzsweGnYRTNJVs0cfr7v/7/X/HSOklJKjbA1Y8gNuQt2o7m7Sh4RIdB5dsxp4sv/9Jo+dKOPYifpvbfJ73+E4gyyOvURZ1x7iO/Y89uf4AdCFqLYXUR8HNrBJjVddMoXuUuPBnupvGVdK8jRxKbXk+imKCNQmTyTIsoZl+LUeiZTQ54IhIAxym2bxatHc6ospJ6r8ifrIALFvla+cT8LxSukjhBFfC9eOHssXX24J5mFi2DaGZZOT25ShwwYz8urLcQwwpWTT5i8ZnX8Ttm3Tq+/5TJ386/iZJZVCkH/LvZTHJK5t0vfsbowfddWJBFl8JwP5QHFpBdKwcUKVabAlPHaAW12WJeqNbBTAqX3l38QoPQyGoQB2EMLGMB2OlMaYuWg5L7y+km6nnsy0iXcQiwrKyn0sV3CkQtlpYO8xIbj+zinsKAPDDdOjfVvyRzYc4LoR+Y9bbatL4pR4lilThY9QVvstAAYSlEpS56g11dK/vUkFsIFpm3TvfhqDBvSia+f2OI6B5br4oSas31vG3Y8+C46LYVkI28KwzWpCeOL5l9l2oBTherTIcrnruivwahP/92/Jas+Zz89j1+79+mZDLulPy5Yn8eyseZSWlRP2bMbkX0uLlnk1YAx4MgUTduzcw9y5L7F3f7G2pbzcLMaM+QV5TZtQUlLKtGkzwDTJyAhz5x3jNBTqs23HHv707AvaSrp06ciIK3+KNA0M10XYDvfcdSOndWyr9zlSFaNo+TvMXLIKvEw+O1DOQdPm5HZt2HWwBNN29LxPt+ym6M33IJxNyJBMujWf5k3CjXYhDQJZUecby97mnxu+QiI5cKCM99as4fDhisARScncF4ooLPgtlw0ZoJWSpIgAaGEI5s1/jQcLHtcPSskJ3Jdk9tyFFE69j2FDL6a4pIS33lmrKcHzPMbcMBLXNhidfwv7Dh5C+FGuHP5HTTeWZWuQTcfR8tXGQgo82+Cqof0o8wWL1m7ADIVZtPJ9zvzJWexd+T7CcdldXMJtkx7GjGRiWoLf/PJqTm3dTL++xrYG0oWyucCmlIhly1cRjUq6djmFZrk5us+yPe6+Zwrbt39dm1gE7NtfzEMPP4nEIjs7k4sH9GZA/564to1phbj73t+xdfsuCgomkZPdBCFM/jxzHiNHjeeVxSvYd+CQZpbbbx3L6V06aeUajoMV8jBdT/FGdSShfplIBvc5h5BrIyIZ7Cot5/wL+mrnePBwJb+f+Soyko3hhvhZv3Pp1a0jhqY3UUeYeFxATt81HDJ5ddEs5j//FMvfmE/Hdq21Q7Mdh7dXr8XXJpoebdw4bgIxH3y/kicfn8K0wklMe2QyC+Y/AzKmrXLpX9/VoPz2/gn4fhUZGZm0POnHTJz0kNZU87wm5I9WTklZrMR0QxokKxwGZcmpLkFCJOzh2KYedzIyiGTnIEIhNu3cy982b8EKuZycG+G6ywdhJa544iw5PTIYO/Z6Wrdqpm9imYLZM59Qflrzypsr3q6xkTq0ZOfOPfr6KhJYuGgpDxZOZ2rhdJ6b/SJS04fNa0ve0LHdgP69yR89grKyw6xe8wFShXF+FTOmF2IYSRAM18b0PA20NIIdU597NOZjZWRihiNYXkTLNh2XJplhQp6DF/Fo2rYTq9dvJabNV+q9/EaScsM4OR7PKp5Un4yImzZuOxbCMPB9g+Li4pSRgHV1qKRi3CBT4MWXXkT60eR43D+WHFBkHly2a9fOVFUtBBHT0ybcPp5TO3VIxtvqMsqKPR/DdXRMrvu1Ifj4GOwsP0IsKw8nFCZiRdmwcT2253F2t9MY1q8HD8xazGfbv+aLPftonjeIbi3ytLobWhhqXHSRsqc6wOdfbNPMZ2idGxwsLsePKTB9OnRoHwchAEsfWFmQaSKFTzRaybqPVqNwSSQDNduhsgruf+ChauAcy6XoldfJzPC4aviQuHy0AxOhGGbI00rW/UK9KZPthyt5etmHWOEsnHCEgWe04q0FRRheGMMyOLNDG0YNG8CCd9fhhzz+sHgN940YSPsmIa3UxvCycSyWzltQxIyn51BaLvlo3QauHJEfWKWQXNjnvHh0kbD+4PfN429AyiiWFaLg4ceISYNDZYe5ZuRYBl4ygoGDh/Pxx59ohUx58FEqjsSwLUGbHzUnVlXO1m27mDzlEdav31z9OrQlR8JYkQyWfrKZhR9u4KUPNzJt2QdMXbyGknAOZkYm2VTR1rP4bNsuHWmoEM5CMqzHKbRvlonthinzsnlm1d85qCitkbzcCJAT2b3E9yVPzZjFuedfxKj8mzlU+o0GWDnE/hf21LNEDVO45urLadksS69fVLSUs3r0p1ffS1m/YQv79h8it2kzzuh+OitWvseSv6zQa3r3PJs5s2cw+7npGCo8M2zun1RANBrArCzY9jI0367auIP5H23m5U+3s+5fMcoi2TjhMK2MCm7udzpm+RF8O4Tpujo7VDh6hmDiyCHkOlInLzuky9y1mymLv6ATV4WTkjsnjKPneedUh0x+tJIundvxystzdBKhtBGrrEBGK/FjlXqeCgCXLJ7PxQN7Y1vga34HU8QYPKgPc2Y9jiEEU6c+qi0+4lkUFkwmJztC926dGXhRT2KxCjZu2kRB4WOawix8QrbAc1RsbBFyLDzXJtMRdMiwuaRNBr8a0I0OrtBc6xoQMiV2wnlKQbb0uemyC8i1oniW4Kvib3jn891pBaOjbaKh34z8/Jpx/GPDVyB9Hph4G8OvuFRz8dZt22nV8iRaNM9MqXpBRWWyAuc4ibQjaNGYZN/+EgwMmjfL0tSrlOD7Qsff6oKWIXWSECQYgQeoqEykOD6uY3AwCpXKacarnX78b0X3YSCi4mVf4gtBlYAS9QIMcCVkGUE6JIgRFSYHgMr4+UIScgTYx79AJLQT81PqFU2zQ+RkdYx74yDbIg5l4Nhi6RW1BOgmtG6RpRFRzjAxR4VnrqP+N4KyZfAjCP1UBuionqDqp4DPM2vUPRKlkMQZhaGjDWW4Lj7NjfigPoaplSuliS19WkoVgsaFqHWY6R7/+wc5bomJkmPciwtpBAFA9eNILwaprC0YSo4Hpcv44bXZJxgsIVsVb5KKrF1HVoohba5Ofuo4sVKMPnN8rW8od6f6g9xFxUaJINM37LSqc0BxHE+QJUMHD+SsM/dpSujUsV2834/fvnZNGXUFjXC6G6jNVnX9X7NmnZSpWkBJRnUUkMxPFDIpUGlLSMjxMRPWEa/AJXfw0Y8i0UTNtceJkxOXUyDXBqCebypIzK1vy/q+qaj/G4x0efWUX6tH09cnasipM4M7xbGv/hIhsHBxPEHGV+kmP7gmqrFOpasEYvGe1EQqGVTULS8hISEupR5y3Di5/hZ3Vke1pvEtCVaCp0V16h6fUcf8+s8VVK6TZNxQu2oUXfy/NdHAGsa/AbsZ8wEXXxAdAAAAAElFTkSuQmCC";

interface InterfarmaciaPreviewModalProps {
  shipment: InterfarmaciaRow | null;
  onClose: () => void;
}

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtMoneyAr(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "0,00";
  return val.toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "0";
  return Math.round(val).toString();
}

function formatFechaHoraRemito(raw: string): string {
  if (!raw) return "";
  const [datePart, timePart] = raw.trim().split(/[T ]/);
  const [y, m, d] = (datePart || "").split("-");
  if (!y || !m || !d) return raw;
  const hhmm = timePart ? timePart.slice(0, 5) : "00:00";
  return `${d}/${m}/${y} ${hhmm}`;
}

function resolveCondicionIva(code?: string): string {
  const up = (code || "").trim().toUpperCase();
  if (!up || up === "RI") return "IVA Responsable Inscripto";
  if (up === "EX") return "IVA Exento";
  if (up === "MT" || up === "MO") return "Responsable Monotributo";
  if (up === "CF") return "Consumidor Final";
  return code || "IVA Responsable Inscripto";
}

function buildInterfarmaciaRemitoHTML(
  shipment: InterfarmaciaRow,
  dbFiscal: SucursalFiscalDbRow | null,
  options: {
    showFilter: "todos" | "diferencias";
    priceMode: "pvp" | "costo";
  }
): string {
  const fechaLiteral = format(new Date(), "EEEE d 'de' MMMM 'de' yyyy", { locale: es });
  const fiscal = {
    razon_social: dbFiscal?.razon_social || shipment.origenFiscal?.razon_social || "",
    domicilio: dbFiscal?.domicilio || shipment.origenFiscal?.domicilio || "",
    ciudad: dbFiscal?.ciudad || shipment.origenFiscal?.ciudad || "",
    provincia: dbFiscal?.provincia || shipment.origenFiscal?.provincia || "",
    cod_postal: dbFiscal?.cod_postal || shipment.origenFiscal?.cod_postal || "",
    telefono: dbFiscal?.telefono || shipment.origenFiscal?.telefono || "",
    cuit: dbFiscal?.cuit || shipment.origenFiscal?.cuit || "",
    iibb: dbFiscal?.iibb || shipment.origenFiscal?.iibb || "",
    condicion_iva: dbFiscal?.condicion_iva || shipment.origenFiscal?.condicion_iva || "RI",
  };

  const branchTitle =
    dbFiscal?.nombre || `FARMAPLUS ${(shipment.sucursalOrigen || "").toUpperCase()}`.trim();
  const razonSocial = fiscal.razon_social.toUpperCase();
  const domicilio = fiscal.domicilio.toUpperCase();
  const ciudadLine = [
    fiscal.ciudad ? fiscal.ciudad.toUpperCase() : "",
    fiscal.provincia ? fiscal.provincia.toUpperCase() : "",
  ]
    .filter(Boolean)
    .join(", ");
  const ciudadConCp = ciudadLine
    ? fiscal.cod_postal
      ? `${ciudadLine} (${fiscal.cod_postal})`
      : ciudadLine
    : "";
  const telefono = fiscal.telefono;
  const cuitParts: string[] = [];
  if (fiscal.cuit) cuitParts.push(`CUIT ${fiscal.cuit}`);
  if (fiscal.iibb) cuitParts.push(`IIBB ${fiscal.iibb}`);
  const cuitLine = cuitParts.join(" - ");
  const ivaLine = resolveCondicionIva(fiscal.condicion_iva);

  const destinoDisplay = (shipment.sucursalDestinoRaw || shipment.sucursalDestino || "").toUpperCase();
  const operadorDisplay = (shipment.usuarioEnvio || "—").toUpperCase();
  const fechaHoraEnvio = formatFechaHoraRemito(shipment.fechaEnvio);

  let lines = shipment.subRows ?? [];
  if (options.showFilter === "diferencias") {
    lines = lines.filter(
      (l) => l.unidadesRecibidas !== null && l.unidadesRecibidas !== l.unidadesEnviadas
    );
  }

  let totalEnvCajas = 0;
  let totalRecCajas = 0;
  let grandTotal = 0;

  const rowsHtml = lines
    .map((line) => {
      const envCajas = Number(line.unidadesEnviadas ?? 0);
      const envUnid = Number(line.unidadesSueltasEnviadas ?? 0);
      const recCajas = line.unidadesRecibidas !== null ? Number(line.unidadesRecibidas) : 0;
      const recUnid = Number(line.unidadesSueltasRecibidas ?? 0);

      const unitPrice =
        options.priceMode === "pvp"
          ? Number(line.precioPvp || line.costoPPP || 0)
          : Number(line.costoPPP || 0);
      const lineTotal = envCajas * unitPrice;

      totalEnvCajas += envCajas;
      totalRecCajas += recCajas;
      grandTotal += lineTotal;

      return `
        <tr>
          <td class="col-prod">${escapeHtml(line.sucursalOrigen)}</td>
          <td class="col-troq">${escapeHtml(line.troquel || "")}</td>
          <td class="col-lab">${escapeHtml((line.sucursalDestino || "").toUpperCase())}</td>
          <td class="col-num">${fmtInt(envCajas)}</td>
          <td class="col-num">${fmtInt(envUnid)}</td>
          <td class="col-num">${fmtInt(recCajas)}</td>
          <td class="col-num">${fmtInt(recUnid)}</td>
          <td class="col-money">${fmtMoneyAr(unitPrice)}</td>
          <td class="col-money">${fmtMoneyAr(lineTotal)}</td>
        </tr>
      `;
    })
    .join("");

  const emptyRowHtml =
    lines.length === 0
      ? `<tr><td colspan="9" style="text-align:center; padding: 14px 0; color:#666;">Sin productos para el filtro seleccionado</td></tr>`
      : "";

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>Envío ${escapeHtml(shipment.nroEnvio)} - ${escapeHtml(branchTitle)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 0;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      width: 794px;
      min-height: 1123px;
      padding: 20px 38px 36px 38px;
      position: relative;
      display: flex;
      flex-direction: column;
    }
    .disclaimer {
      text-align: center;
      font-size: 11px;
      color: #555555;
      letter-spacing: 0.2px;
      margin-bottom: 4px;
    }
    .top-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 1px solid #333333;
      padding-bottom: 4px;
      margin-bottom: 10px;
    }
    .fiscal-left {
      display: flex;
      flex-direction: column;
      gap: 1.5px;
      font-size: 9.5px;
      line-height: 1.25;
      color: #111111;
    }
    .fiscal-title {
      font-size: 15px;
      font-weight: 700;
      letter-spacing: 0.1px;
      margin-bottom: 2px;
    }
    .header-right {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      justify-content: space-between;
      align-self: stretch;
    }
    .plex-logo {
      height: 30px;
      width: auto;
      margin-top: 2px;
    }
    .print-date {
      font-size: 9.5px;
      color: #222222;
      margin-top: 18px;
    }
    .doc-meta {
      text-align: center;
      margin: 4px 0 14px 0;
      line-height: 1.35;
      font-size: 13px;
      color: #111111;
    }
    .doc-meta-title {
      font-size: 13.5px;
      font-weight: 400;
    }
    table.table-data {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.5px;
    }
    table.table-data thead tr.group-row th {
      font-weight: 700;
      font-size: 10px;
      padding: 0 4px 1px 4px;
      text-align: center;
    }
    table.table-data thead tr.col-row th {
      font-weight: 700;
      font-size: 10px;
      padding: 1px 4px 4px 4px;
      border-bottom: 1.25px solid #000000;
      text-align: left;
      white-space: nowrap;
    }
    table.table-data thead tr.col-row th.num,
    table.table-data thead tr.col-row th.money {
      text-align: right;
    }
    table.table-data tbody td {
      padding: 4px 4px 3px 4px;
      vertical-align: top;
      line-height: 1.25;
    }
    table.table-data tbody td.col-prod {
      width: 34%;
    }
    table.table-data tbody td.col-troq {
      width: 11%;
      white-space: nowrap;
    }
    table.table-data tbody td.col-lab {
      width: 14%;
    }
    table.table-data tbody td.col-num {
      width: 6.5%;
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    table.table-data tbody td.col-money {
      width: 11%;
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    tr.totals-row td {
      border-top: 1.25px solid #000000;
      padding-top: 4px;
      font-weight: 700;
      font-size: 10px;
      font-variant-numeric: tabular-nums;
    }
    .footer {
      margin-top: auto;
      padding-top: 16px;
      position: relative;
      text-align: center;
      font-size: 9.5px;
      color: #222222;
    }
    .footer-line {
      border-top: 1px solid #666666;
      position: relative;
      top: 6px;
    }
    .footer-label {
      display: inline-block;
      background: #ffffff;
      padding: 0 8px;
      position: relative;
      z-index: 1;
    }
    @media print {
      .page {
        width: 100%;
        min-height: 100vh;
        padding: 10mm 12mm 12mm 12mm;
      }
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="disclaimer">DOCUMENTO NO VALIDO COMO FACTURA</div>

    <div class="top-header">
      <div class="fiscal-left">
        <div class="fiscal-title">${escapeHtml(branchTitle)}</div>
        ${razonSocial ? `<div>${escapeHtml(razonSocial)}</div>` : ""}
        ${domicilio ? `<div>${escapeHtml(domicilio)}</div>` : ""}
        ${ciudadConCp ? `<div>${escapeHtml(ciudadConCp)}</div>` : ""}
        ${telefono ? `<div>${escapeHtml(telefono)}</div>` : ""}
        ${cuitLine ? `<div>${escapeHtml(cuitLine)}</div>` : ""}
        <div>${escapeHtml(ivaLine)}</div>
      </div>
      <div class="header-right">
        <img class="plex-logo" src="data:image/png;base64,${PLEX_LOGO_B64}" alt="plexDK" />
        <div class="print-date">${escapeHtml(fechaLiteral)}</div>
      </div>
    </div>

    <div class="doc-meta">
      <div class="doc-meta-title">Envío a Sucursales</div>
      <div>Nro. Envio: ${escapeHtml(shipment.nroEnvio)} - Fecha y Hora: ${escapeHtml(fechaHoraEnvio)}</div>
      <div>Sucursal Destino: ${escapeHtml(destinoDisplay)}</div>
      <div>Operador Envío: ${escapeHtml(operadorDisplay)}</div>
    </div>

    <table class="table-data">
      <thead>
        <tr class="group-row">
          <th colspan="3"></th>
          <th colspan="2">Enviado</th>
          <th colspan="2">Recibido</th>
          <th colspan="2"></th>
        </tr>
        <tr class="col-row">
          <th>Producto</th>
          <th>Troquel</th>
          <th>Laboratorio</th>
          <th class="num">Cajas</th>
          <th class="num">Unid.</th>
          <th class="num">Cajas</th>
          <th class="num">Unid.</th>
          <th class="money">Precio</th>
          <th class="money">Total</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || emptyRowHtml}
        <tr class="totals-row">
          <td colspan="3">Totales</td>
          <td class="col-num">${fmtInt(totalEnvCajas)}</td>
          <td class="col-num"></td>
          <td class="col-num">${fmtInt(totalRecCajas)}</td>
          <td class="col-num"></td>
          <td class="col-money"></td>
          <td class="col-money">${fmtMoneyAr(grandTotal)}</td>
        </tr>
      </tbody>
    </table>

    <div class="footer">
      <div class="footer-line"></div>
      <span class="footer-label">Página 1 de 1</span>
    </div>
  </div>
</body>
</html>`;
}

function printHtmlDocument(html: string) {
  const printFrame = document.createElement("iframe");
  printFrame.style.position = "fixed";
  printFrame.style.right = "0";
  printFrame.style.bottom = "0";
  printFrame.style.width = "0";
  printFrame.style.height = "0";
  printFrame.style.border = "0";
  document.body.appendChild(printFrame);

  const frameDoc = printFrame.contentWindow?.document;
  if (!frameDoc) {
    document.body.removeChild(printFrame);
    return;
  }

  frameDoc.open();
  frameDoc.write(html);
  frameDoc.close();

  const triggerPrint = () => {
    try {
      printFrame.contentWindow?.focus();
      printFrame.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (printFrame.parentNode) printFrame.parentNode.removeChild(printFrame);
      }, 1500);
    }
  };

  setTimeout(triggerPrint, 250);
}

export function InterfarmaciaPreviewModal({
  shipment,
  onClose,
}: InterfarmaciaPreviewModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const a4ContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [a4Scale, setA4Scale] = useState(0.35);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [showFilter, setShowFilter] = useState<"todos" | "diferencias">("todos");
  const [priceMode, setPriceMode] = useState<"pvp" | "costo">("pvp");
  const [dbFiscal, setDbFiscal] = useState<SucursalFiscalDbRow | null>(null);

  useEffect(() => {
    if (!shipment) {
      setDbFiscal(null);
      return;
    }
    let cancelled = false;
    fetchSucursalFiscal(shipment.sucursalOrigenRaw || shipment.sucursalOrigen).then((res) => {
      if (!cancelled) setDbFiscal(res);
    });
    return () => {
      cancelled = true;
    };
  }, [shipment]);

  const titleLabel = shipment ? `Envío ${shipment.nroEnvio}` : "Interfarmacia";
  const branchLabel = shipment
    ? `${shipment.sucursalOrigen} → ${shipment.sucursalDestino}`
    : "Sucursal";

  useEffect(() => {
    if (!shipment) return;
    setCurrentPage(1);
  }, [shipment, showFilter, priceMode]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [totalPages, currentPage]);

  useEffect(() => {
    if (!shipment) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [shipment, onClose]);

  const handleIframeLoad = useCallback(() => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (doc) {
        const totalsRow = doc.querySelector(".totals-row");
        const table = doc.querySelector(".table-data");
        let contentBottom = 0;

        if (totalsRow) {
          contentBottom = totalsRow.getBoundingClientRect().bottom;
        } else if (table) {
          contentBottom = table.getBoundingClientRect().bottom;
        } else {
          contentBottom = doc.body.getBoundingClientRect().height;
        }

        if (contentBottom > 0) {
          if (contentBottom <= 1060) {
            setTotalPages(1);
          } else {
            setTotalPages(Math.max(1, Math.ceil(contentBottom / 1123)));
          }
        }
      }
    } catch {
      // fallback
    }
  }, []);

  useEffect(() => {
    if (!shipment) return;
    const el = a4ContainerRef.current;
    if (!el) return;

    const updateScale = () => {
      if (el.clientHeight > 0) {
        setA4Scale(el.clientHeight / 1123);
      }
    };

    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shipment]);

  const fechaImpresion = useMemo(() => {
    return format(new Date(), "EEEE d 'de' MMMM 'de' yyyy", { locale: es });
  }, []);

  const reportHtml = useMemo(() => {
    if (!shipment) return "";
    return buildInterfarmaciaRemitoHTML(shipment, dbFiscal, { showFilter, priceMode });
  }, [shipment, dbFiscal, showFilter, priceMode]);

  const handlePrint = useCallback(() => {
    if (!reportHtml) return;
    printHtmlDocument(reportHtml);
  }, [reportHtml]);

  return (
    <AnimatePresence>
      {shipment && (
        <motion.div
          ref={containerRef}
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1, transition: spring.slow }}
          exit={{ opacity: 0, y: 12, scale: 0.98, transition: spring.slow.exit }}
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-2.5 pointer-events-none w-[635px] max-w-[95vw]"
        >
          {/* Panel flotante superior de previsualización */}
          <Elevated
            offset={2}
            shadowLevel={3}
            className="w-full h-[500px] max-h-[calc(100vh-100px)] rounded-xl pointer-events-auto flex flex-col overflow-hidden"
          >
            {/* Header superior */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border/40">
              <div className="flex flex-col gap-0.5">
                <span className={cn(typeClass("caption"), "text-foreground font-normal")}>
                  {titleLabel}
                </span>
                <span className={cn(typeClass("micro"), "text-muted-foreground")}>
                  {fechaImpresion}
                </span>
              </div>

              <div className="flex flex-col items-end gap-0.5 text-right">
                <span className={cn(typeClass("caption"), "text-foreground font-normal")}>
                  {branchLabel}
                </span>
                <span className={cn(typeClass("micro"), "text-muted-foreground")}>
                  Envío a Sucursales
                </span>
              </div>
            </div>

            {/* Contenido del recuadro */}
            <div className="flex-1 p-2.5 min-h-0 flex items-start justify-start gap-2.5">
              {/* Hoja A4 con dimensión y proporción exacta (210/297) */}
              <div
                ref={a4ContainerRef}
                className="relative h-full aspect-[210/297] bg-white rounded-lg shadow-md border border-black/5 shrink-0 overflow-hidden"
              >
                {reportHtml ? (
                  <iframe
                    ref={iframeRef}
                    srcDoc={reportHtml}
                    onLoad={handleIframeLoad}
                    title="Previsualización Envío a Sucursales"
                    className="border-none pointer-events-none origin-top-left select-none bg-white absolute top-0 left-0 transition-transform duration-200"
                    style={{
                      width: 794,
                      height: Math.max(1123, 1123 * totalPages),
                      transform: `scale(${a4Scale}) translateY(-${(currentPage - 1) * 1123}px)`,
                      transformOrigin: "top left",
                    }}
                  />
                ) : null}

                {/* Botones flotantes por encima de la hoja */}
                <div className="absolute bottom-2.5 inset-x-2.5 z-10 flex items-center justify-between pointer-events-auto">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (totalPages > 1) {
                        setCurrentPage((prev) => (prev % totalPages) + 1);
                      }
                    }}
                    className="h-8 px-3.5 bg-[#484848] text-white hover:bg-[#545454] active:scale-[0.98] rounded-lg text-xs whitespace-nowrap shrink-0 transition-all duration-80 cursor-pointer shadow-sm"
                  >
                    {currentPage}/{totalPages} Paginas
                  </Button>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      aria-label="Imprimir / Descargar PDF"
                      onClick={handlePrint}
                      className="size-8 bg-[#484848] text-white hover:bg-[#545454] active:scale-[0.98] rounded-lg shrink-0 transition-all duration-80 cursor-pointer p-0 flex items-center justify-center shadow-sm"
                    >
                      <Download className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label="Ampliar"
                      className="size-8 bg-[#484848] text-white hover:bg-[#545454] active:scale-[0.98] rounded-lg shrink-0 transition-all duration-80 cursor-pointer p-0 flex items-center justify-center shadow-sm"
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              {/* Columna derecha: Filtros de Fluid con RadioGroup */}
              <div className="flex flex-col gap-3.5 flex-1 min-w-0 shrink-0 pt-0.5 overflow-y-auto overflow-x-hidden max-h-full pr-1.5 scrollbar-none">
                <div className="flex flex-col gap-1 w-full">
                  <span className={cn(typeClass("micro"), "text-muted-foreground px-4")}>
                    Mostrar
                  </span>
                  <RadioGroup
                    value={showFilter}
                    onValueChange={(v) => setShowFilter(v as "todos" | "diferencias")}
                    className="w-full gap-1.5"
                  >
                    {[
                      { id: "todos", label: "Todos los productos" },
                      { id: "diferencias", label: "Solo con diferencia" },
                    ].map((item, idx) => (
                      <RadioItem
                        key={item.id}
                        index={idx}
                        value={item.id}
                        label={item.label}
                        className="w-full h-9 px-4 text-xs font-normal"
                      />
                    ))}
                  </RadioGroup>
                </div>

                <div className="flex flex-col gap-1 w-full">
                  <span className={cn(typeClass("micro"), "text-muted-foreground px-4")}>
                    Valorización
                  </span>
                  <RadioGroup
                    value={priceMode}
                    onValueChange={(v) => setPriceMode(v as "pvp" | "costo")}
                    className="w-full gap-1.5"
                  >
                    {[
                      { id: "pvp", label: "Precio PVP" },
                      { id: "costo", label: "Costo PPP" },
                    ].map((item, idx) => (
                      <RadioItem
                        key={item.id}
                        index={idx}
                        value={item.id}
                        label={item.label}
                        className="w-full h-9 px-4 text-xs font-normal"
                      />
                    ))}
                  </RadioGroup>
                </div>
              </div>
            </div>
          </Elevated>

          {/* Barra flotante inferior de previsualización (dock) */}
          <Elevated
            offset={2}
            shadowLevel={3}
            className="w-full rounded-xl pointer-events-auto"
          >
            <Toolbar
              aria-label="Barra flotante de previsualización"
              className="h-11 w-full px-2.5 py-1.5 rounded-xl border-none bg-transparent shadow-none flex items-center justify-start gap-1 pointer-events-auto"
            >
              <Button
                variant="ghost"
                className="h-8 px-3.5 bg-active text-foreground hover:bg-active/80 active:scale-[0.98] rounded-lg text-xs whitespace-nowrap shrink-0 transition-all duration-80 cursor-pointer"
              >
                {titleLabel}
              </Button>
              <Button
                variant="ghost"
                className="h-8 px-3.5 bg-active text-foreground hover:bg-active/80 active:scale-[0.98] rounded-lg text-xs whitespace-nowrap shrink-0 transition-all duration-80 cursor-pointer"
              >
                Envío a Sucursales
              </Button>
              <Button
                variant="ghost"
                onClick={handlePrint}
                className="h-8 px-3.5 text-foreground hover:bg-active/60 active:scale-[0.98] rounded-lg text-xs whitespace-nowrap shrink-0 transition-all duration-80 cursor-pointer flex items-center gap-1.5 ml-0.5"
              >
                <HugeiconsIcon
                  icon={PrinterIcon}
                  size={14}
                  strokeWidth={1.8}
                  className="text-muted-foreground"
                />
                Imprimir
              </Button>
            </Toolbar>
          </Elevated>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
