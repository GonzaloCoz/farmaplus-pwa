"use client";

import { motion } from "motion/react";
import { useCallback, useMemo, useRef, useState } from "react";
import { usePieHover, usePieStable } from "./pie-context";

export interface PieTicksProps {
  /** Total number of radial ticks around the ring. Default: 96 */
  tickCount?: number;
  /** Stroke width of each tick in px. Default: 1.75 */
  tickWidth?: number;
  /** Hover behavior: "tick" grows each tick under the pointer and settles slowly, leaving a trail */
  hoverEffect?: "tick" | "none";
  /** Optional gap in radians trimmed from each slice boundary when multiple slices exist */
  sliceGap?: number;
}

interface ComputedTick {
  angle: number;
  sliceIndex: number;
  color: string;
  tickIdx: number;
}

function normalizeAngle(rad: number, fullStart: number): number {
  const twoPi = Math.PI * 2;
  let a = rad - fullStart;
  a = ((a % twoPi) + twoPi) % twoPi;
  return fullStart + a;
}

export function PieTicks({
  tickCount = 96,
  tickWidth = 1.75,
  hoverEffect = "tick",
  sliceGap = 0.11,
}: PieTicksProps) {
  const { arcs, innerRadius, outerRadius, hoverOffset, getColor } = usePieStable();
  const { hoveredIndex, setHoveredIndex } = usePieHover();
  const groupRef = useRef<SVGGElement | null>(null);
  const [activeTickIdx, setActiveTickIdx] = useState<number | null>(null);

  const fullStart = arcs[0]?.startAngle ?? 0;
  const fullEnd = arcs[arcs.length - 1]?.endAngle ?? Math.PI * 2;
  const totalSpan = Math.max(fullEnd - fullStart, 0.0001);

  const ticks = useMemo<ComputedTick[]>(() => {
    if (!arcs.length || outerRadius <= innerRadius) return [];

    const step = totalSpan / tickCount;
    const halfGap = arcs.length > 1 ? sliceGap / 2 : 0;
    const result: ComputedTick[] = [];
    const representedSlices = new Set<number>();

    for (let i = 0; i < tickCount; i++) {
      const angle = fullStart + (i + 0.5) * step;
      const match = arcs.find((a) => {
        const span = a.endAngle - a.startAngle;
        const effectiveHalfGap = Math.min(halfGap, span * 0.28);
        return angle >= a.startAngle + effectiveHalfGap && angle <= a.endAngle - effectiveHalfGap;
      });
      if (!match) continue;
      representedSlices.add(match.index);
      result.push({
        angle,
        sliceIndex: match.index,
        color: getColor(match.index),
        tickIdx: i,
      });
    }

    // Garantizar al menos 1 tick visible para estados muy pequenos
    for (const a of arcs) {
      if (!representedSlices.has(a.index)) {
        const midAngle = (a.startAngle + a.endAngle) / 2;
        result.push({
          angle: midAngle,
          sliceIndex: a.index,
          color: getColor(a.index),
          tickIdx: 1000 + a.index,
        });
      }
    }

    return result;
  }, [arcs, innerRadius, outerRadius, tickCount, sliceGap, getColor, fullStart, totalSpan]);

  const handlePointerMove = useCallback(
    (e: React.MouseEvent<SVGCircleElement>) => {
      if (!groupRef.current || !arcs.length) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      const dist = Math.hypot(dx, dy);

      // Ignore pointer inside the center hole
      if (dist < innerRadius - 4) {
        setActiveTickIdx(null);
        setHoveredIndex(null);
        return;
      }

      // Convert screen atan2 (0 at 3 o'clock) to d3-pie angle (0 at 12 o'clock)
      const rawAngle = Math.atan2(dy, dx) + Math.PI / 2;
      const angle = normalizeAngle(rawAngle, fullStart);

      const step = totalSpan / tickCount;
      const idx = Math.floor((angle - fullStart) / step);
      const clampedIdx = ((idx % tickCount) + tickCount) % tickCount;
      setActiveTickIdx(clampedIdx);

      const matchedArc = arcs.find((a) => angle >= a.startAngle && angle <= a.endAngle);
      setHoveredIndex(matchedArc ? matchedArc.index : null);
    },
    [arcs, innerRadius, fullStart, totalSpan, tickCount, setHoveredIndex]
  );

  const handlePointerLeave = useCallback(() => {
    setActiveTickIdx(null);
    setHoveredIndex(null);
  }, [setHoveredIndex]);

  const rIn = innerRadius + 2;
  const rOut = outerRadius;
  const spikeLen = hoverEffect === "tick" ? Math.max(hoverOffset - 2, 10) : 0;

  return (
    <g ref={groupRef}>
      {ticks.map((t) => {
        const isTickActive = hoverEffect === "tick" && activeTickIdx === t.tickIdx;
        const isNeighbor =
          hoverEffect === "tick" &&
          activeTickIdx !== null &&
          (Math.abs(activeTickIdx - t.tickIdx) === 1 ||
            Math.abs(activeTickIdx - t.tickIdx) === tickCount - 1) &&
          hoveredIndex === t.sliceIndex;
        const isDimmed = hoveredIndex !== null && hoveredIndex !== t.sliceIndex;

        const cos = Math.cos(t.angle - Math.PI / 2);
        const sin = Math.sin(t.angle - Math.PI / 2);

        const x1 = cos * rIn;
        const y1 = sin * rIn;
        const extra = isTickActive ? spikeLen : isNeighbor ? spikeLen * 0.45 : 0;
        const targetR = rOut + extra;
        const x2 = cos * targetR;
        const y2 = sin * targetR;

        // Fast attack when growing under pointer, slow settle when leaving to create the trail
        const growing = extra > 0;
        const lengthTransition = growing
          ? { duration: 0.08, ease: "easeOut" as const }
          : { duration: 0.72, ease: [0.16, 1, 0.3, 1] as const };

        return (
          <motion.line
            key={t.tickIdx}
            x1={x1}
            y1={y1}
            initial={{ x2: x1, y2: y1, opacity: 0 }}
            animate={{
              x2,
              y2,
              opacity: isDimmed ? 0.24 : 1,
            }}
            transition={{
              x2: lengthTransition,
              y2: lengthTransition,
              opacity: { duration: 0.18 },
            }}
            stroke={t.color}
            strokeWidth={isTickActive ? tickWidth + 0.6 : tickWidth}
            strokeLinecap="round"
            className="pointer-events-none"
          />
        );
      })}

      {/* Single continuous circular hit surface for silky per-tick pointer tracking */}
      <circle
        cx={0}
        cy={0}
        r={outerRadius + hoverOffset}
        fill="transparent"
        className="cursor-pointer"
        onMouseMove={handlePointerMove}
        onMouseLeave={handlePointerLeave}
      />
    </g>
  );
}

PieTicks.displayName = "PieTicks";

export default PieTicks;
