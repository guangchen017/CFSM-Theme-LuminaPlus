import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { ChevronDown, Globe2 } from "lucide-react";
import { getLocale, t } from "@/i18n";
import { getDisplayRegionCode } from "@/utils/geo";
import { landRows, regionLocations } from "./globeGeography.json";
import "@/styles/node-globe.css";

interface GlobeNode {
  region: string;
  online: boolean | null;
}

type Vector = [x: number, y: number, z: number];
type Location = [longitude: number, latitude: number];

const TO_RADIANS = Math.PI / 180;
const START_VIEW: Location = [18, 22];
const LOCATIONS: Record<string, number[]> = regionLocations;

function toVector(longitude: number, latitude: number): Vector {
  const lon = longitude * TO_RADIANS;
  const lat = latitude * TO_RADIANS;
  const parallel = Math.cos(lat);
  return [Math.sin(lon) * parallel, Math.sin(lat), Math.cos(lon) * parallel];
}

const LAND = landRows.flatMap(([latitude, ...longitudes]) =>
  longitudes.map((longitude) => toVector(longitude, latitude)),
);

interface RegionGroup {
  code: string;
  location: Location;
  vector: Vector;
  total: number;
  online: number;
}

function groupNodes(nodes: readonly GlobeNode[]) {
  const groups = new Map<string, RegionGroup>();
  let unmapped = 0;
  for (const node of nodes) {
    const code = getDisplayRegionCode(node.region);
    const coordinates = LOCATIONS[code];
    if (!coordinates) {
      unmapped += 1;
      continue;
    }
    let group = groups.get(code);
    if (!group) {
      const location: Location = [coordinates[0], coordinates[1]];
      group = { code, location, vector: toVector(...location), total: 0, online: 0 };
      groups.set(code, group);
    }
    group.total += 1;
    if (node.online) group.online += 1;
  }
  return {
    groups: [...groups.values()].sort((a, b) => b.total - a.total || a.code.localeCompare(b.code)),
    unmapped,
  };
}

function createProjector([longitude, latitude]: Location, x: number, y: number, radius: number) {
  const lon = longitude * TO_RADIANS;
  const lat = latitude * TO_RADIANS;
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  return ([vx, vy, vz]: Vector) => {
    const forward = vx * sinLon + vz * cosLon;
    return {
      x: x + radius * (vx * cosLon - vz * sinLon),
      y: y - radius * (vy * cosLat - forward * sinLat),
      depth: vy * sinLat + forward * cosLat,
    };
  };
}

function drawGlobe(
  canvas: HTMLCanvasElement,
  view: Location,
  groups: RegionGroup[],
  selected: string | undefined,
) {
  const { clientWidth: width, clientHeight: height } = canvas;
  const context = canvas.getContext("2d");
  if (!context || !width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  const x = width / 2;
  const y = height / 2;
  const radius = Math.min(width, height) * 0.433;
  const project = createProjector(view, x, y, radius);
  const ocean = context.createRadialGradient(x - radius * 0.33, y - radius * 0.4, 0, x, y, radius);
  ocean.addColorStop(0, "#193b59");
  ocean.addColorStop(0.78, "#10263f");
  ocean.addColorStop(1, "#0b1a2e");
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fillStyle = ocean;
  context.fill();
  context.strokeStyle = "#5692c4";
  context.shadowColor = "#429eef70";
  context.shadowBlur = 18;
  context.stroke();
  context.shadowBlur = 0;

  const land = context.createRadialGradient(x - radius * 0.26, y - radius * 0.33, 0, x, y, radius);
  land.addColorStop(0, "#83c9e2");
  land.addColorStop(0.75, "#4b8fac");
  land.addColorStop(1, "#315573");
  context.fillStyle = land;
  const dot = Math.max(0.7, radius / 108);
  context.beginPath();
  for (const vector of LAND) {
    const point = project(vector);
    if (point.depth <= 0.04) continue;
    const size = dot * (0.55 + 0.45 * point.depth);
    context.moveTo(point.x + size, point.y);
    context.arc(point.x, point.y, size, 0, 2 * Math.PI);
  }
  context.fill();

  const markers = groups.map((group) => ({ ...project(group.vector), group }));
  markers.sort((a, b) => Number(a.group.code === selected) - Number(b.group.code === selected));
  for (const marker of markers) {
    if (marker.depth <= 0.04) continue;
    const active = marker.group.code === selected;
    const color = marker.group.online > 0 ? "#66f1ce" : "#b2bed2";
    const size = active ? 5 : 3.5;
    context.beginPath();
    context.arc(marker.x, marker.y, size + (active ? 5 : 3), 0, 2 * Math.PI);
    context.fillStyle = "#081929";
    context.fill();
    context.strokeStyle = color;
    context.globalAlpha = active ? 0.85 : 0.45;
    context.stroke();
    context.globalAlpha = 1;
    context.beginPath();
    context.arc(marker.x, marker.y, size, 0, 2 * Math.PI);
    context.fillStyle = color;
    context.fill();
  }
  return markers;
}

export function NodeGlobe({ nodes }: { nodes: readonly GlobeNode[] }) {
  const { groups, unmapped } = useMemo(() => groupNodes(nodes), [nodes]);
  const regionNames = useMemo(() => new Intl.DisplayNames([getLocale()], { type: "region" }), []);
  const [view, setView] = useState<Location | null>(null);
  const [selected, setSelected] = useState<string>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markers = useRef<ReturnType<typeof drawGlobe>>(undefined);
  const drag = useRef<{ x: number; y: number; origin: Location; moved: boolean } | null>(null);
  const currentView = view ?? groups[0]?.location ?? START_VIEW;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        markers.current = drawGlobe(canvas, currentView, groups, selected);
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [currentView, groups, selected]);

  function focusRegion(group: RegionGroup) {
    setSelected(group.code);
    setView(group.location);
  }

  function startDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, origin: currentView, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function rotate(event: PointerEvent<HTMLCanvasElement>) {
    const gesture = drag.current;
    if (!gesture || !event.isPrimary) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    const [longitude, latitude] = gesture.origin;
    setView([(longitude - dx * 0.55) % 360, Math.max(-85, Math.min(85, latitude + dy * 0.55))]);
  }

  function finishDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary) return;
    const gesture = drag.current;
    drag.current = null;
    if (!gesture || gesture.moved) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const marker = markers.current
      ?.filter((point) => point.depth > 0.04)
      .map((point) => ({ ...point, distance: Math.hypot(point.x - x, point.y - y) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (marker && marker.distance <= 14) focusRegion(marker.group);
  }

  return (
    <details className="node-globe" open>
      <summary className="node-globe-heading">
        <Globe2 size={17} aria-hidden />
        <span>{t("globe.title")}</span>
        <span className="node-globe-coverage">{t("globe.coverage", { count: groups.length })}</span>
        <ChevronDown className="node-globe-chevron" size={16} aria-hidden />
      </summary>
      <div className="node-globe-content">
        <div className="node-globe-stage">
          <canvas
            ref={canvasRef}
            aria-hidden
            onPointerDown={startDrag}
            onPointerMove={rotate}
            onPointerUp={finishDrag}
            onLostPointerCapture={() => { drag.current = null; }}
          />
          <span className="node-globe-drag">{t("globe.drag")}</span>
        </div>
        <div className="node-globe-panel">
          <p className="node-globe-note">{t("globe.approximate")}</p>
          <ul className="node-globe-regions">
            {groups.map((group) => (
              <li key={group.code}>
                <button type="button" aria-pressed={selected === group.code} onClick={() => focusRegion(group)}>
                  <span className="node-globe-marker" data-online={group.online > 0} aria-hidden />
                  <span>{regionNames.of(group.code) ?? group.code}</span>
                  <span className="node-globe-count">
                    {t("globe.online", { online: group.online, total: group.total })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {unmapped > 0 && <p className="node-globe-note">{t("globe.unmapped", { count: unmapped })}</p>}
        </div>
      </div>
    </details>
  );
}
