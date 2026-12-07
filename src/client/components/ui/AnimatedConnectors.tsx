import { useCallback, useEffect, useState, type RefObject } from "react";

export interface ConnectorPaths {
  width: number;
  height: number;
  src: string;
  tl: string;
  tr: string;
  bl: string;
  br: string;
}

export interface RadialConnectorRefs {
  stage: RefObject<HTMLDivElement | null>;
  src: RefObject<HTMLDivElement | null>;
  hub: RefObject<HTMLDivElement | null>;
  tl: RefObject<HTMLElement | null>;
  tr: RefObject<HTMLElement | null>;
  bl: RefObject<HTMLElement | null>;
  br: RefObject<HTMLElement | null>;
}

function toRelativeBox(el: Element, sr: DOMRect) {
  const rect = el.getBoundingClientRect();
  return {
    left: rect.left - sr.left,
    right: rect.right - sr.left,
    top: rect.top - sr.top,
    bottom: rect.bottom - sr.top,
    cx: (rect.left + rect.right) / 2 - sr.left,
    cy: (rect.top + rect.bottom) / 2 - sr.top
  };
}

export function AnimatedRadialConnectors({ refs }: { refs: RadialConnectorRefs }) {
  const [paths, setPaths] = useState<ConnectorPaths | null>(null);

  const recompute = useCallback(() => {
    if (window.innerWidth < 1024) {
      return;
    }
    const { stage, src, hub, tl, tr, bl, br } = refs;
    if (
      !stage.current ||
      !src.current ||
      !hub.current ||
      !tl.current ||
      !tr.current ||
      !bl.current ||
      !br.current
    ) {
      return;
    }

    const sr = stage.current.getBoundingClientRect();
    const s = toRelativeBox(src.current, sr);
    const h = toRelativeBox(hub.current, sr);
    const cTL = toRelativeBox(tl.current, sr);
    const cTR = toRelativeBox(tr.current, sr);
    const cBL = toRelativeBox(bl.current, sr);
    const cBR = toRelativeBox(br.current, sr);

    const leftGutterX = (cTL.right + s.left) / 2;
    const rightGutterX = (s.right + cTR.left) / 2;

    setPaths({
      width: sr.width,
      height: sr.height,
      src: `M ${s.cx} ${s.bottom} L ${h.cx} ${h.top}`,
      tl: `M ${h.left} ${h.cy} C ${leftGutterX} ${h.cy}, ${leftGutterX} ${cTL.cy}, ${cTL.right} ${cTL.cy}`,
      tr: `M ${h.right} ${h.cy} C ${rightGutterX} ${h.cy}, ${rightGutterX} ${cTR.cy}, ${cTR.left} ${cTR.cy}`,
      bl: `M ${h.left} ${h.cy} C ${leftGutterX} ${h.cy}, ${leftGutterX} ${cBL.cy}, ${cBL.right} ${cBL.cy}`,
      br: `M ${h.right} ${h.cy} C ${rightGutterX} ${h.cy}, ${rightGutterX} ${cBR.cy}, ${cBR.left} ${cBR.cy}`
    });
  }, [refs]);

  useEffect(() => {
    recompute();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(recompute) : null;
    if (refs.stage.current) {
      observer?.observe(refs.stage.current);
    }
    window.addEventListener("load", recompute);
    window.addEventListener("resize", recompute);
    return () => {
      observer?.disconnect();
      window.removeEventListener("load", recompute);
      window.removeEventListener("resize", recompute);
    };
  }, [recompute, refs.stage]);

  return (
    <svg
      id="dist-svg"
      fill="none"
      aria-hidden="true"
      className="sv-dist-svg"
      viewBox={paths ? `0 0 ${paths.width} ${paths.height}` : undefined}
    >
      <defs>
        <linearGradient
          id="pulse-grad-down"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="0"
          y2="100%"
        >
          <stop offset="0%" stopColor="#424935" stopOpacity="0.2" />
          <stop offset="55%" stopColor="#8AC81D" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#D5FF8D" stopOpacity="1" />
        </linearGradient>
        <linearGradient id="pulse-grad-left" x1="100%" y1="50%" x2="0%" y2="50%">
          <stop offset="0%" stopColor="#5D8E0D" stopOpacity="0.35" />
          <stop offset="60%" stopColor="#B8F842" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#D5FF8D" stopOpacity="1" />
        </linearGradient>
        <linearGradient id="pulse-grad-right" x1="0%" y1="50%" x2="100%" y2="50%">
          <stop offset="0%" stopColor="#5D8E0D" stopOpacity="0.35" />
          <stop offset="60%" stopColor="#B8F842" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#D5FF8D" stopOpacity="1" />
        </linearGradient>
        <filter id="pulse-soft-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <path d={paths?.src} stroke="#2A2A2E" strokeWidth="1.75" strokeLinecap="round" />
      <path d={paths?.tl} stroke="#2A2A2E" strokeWidth="1.75" strokeLinecap="round" />
      <path d={paths?.tr} stroke="#2A2A2E" strokeWidth="1.75" strokeLinecap="round" />
      <path d={paths?.bl} stroke="#2A2A2E" strokeWidth="1.75" strokeLinecap="round" />
      <path d={paths?.br} stroke="#2A2A2E" strokeWidth="1.75" strokeLinecap="round" />

      <path
        d={paths?.src}
        pathLength={100}
        stroke="url(#pulse-grad-down)"
        strokeWidth="2.25"
        strokeLinecap="round"
        filter="url(#pulse-soft-glow)"
        className="dist-pulse-down"
      />
      <path
        d={paths?.tl}
        pathLength={100}
        stroke="url(#pulse-grad-left)"
        strokeWidth="2.25"
        strokeLinecap="round"
        filter="url(#pulse-soft-glow)"
        className="dist-pulse-branch dist-delay-0"
      />
      <path
        d={paths?.tr}
        pathLength={100}
        stroke="url(#pulse-grad-right)"
        strokeWidth="2.25"
        strokeLinecap="round"
        filter="url(#pulse-soft-glow)"
        className="dist-pulse-branch dist-delay-1"
      />
      <path
        d={paths?.bl}
        pathLength={100}
        stroke="url(#pulse-grad-left)"
        strokeWidth="2.25"
        strokeLinecap="round"
        filter="url(#pulse-soft-glow)"
        className="dist-pulse-branch dist-delay-2"
      />
      <path
        d={paths?.br}
        pathLength={100}
        stroke="url(#pulse-grad-right)"
        strokeWidth="2.25"
        strokeLinecap="round"
        filter="url(#pulse-soft-glow)"
        className="dist-pulse-branch dist-delay-3"
      />
    </svg>
  );
}
