import { Activity, EyeOff, Loader2 } from 'lucide-react';
import {
  OCCLUSION_COLORS,
  classifyDistance,
  type OcclusionBand,
  type OcclusionReport,
} from '../engine/occlusionAnalysis';
import type { AnalysisStatus } from '../types';

interface LegendBand {
  band: OcclusionBand;
  range: string;
  label: string;
}

const LEGEND_BANDS: LegendBand[] = [
  { band: 'collision', range: '< 0.00 mm', label: 'Çakışma' },
  { band: 'contact', range: '0.00–0.10', label: 'Temas' },
  { band: 'near', range: '0.10–0.25', label: 'Yakın' },
  { band: 'clearance', range: '0.25–0.50', label: 'Açıklık' },
  { band: 'none', range: '> 0.50 mm', label: 'Temas yok' },
];

interface OcclusionLegendProps {
  report: OcclusionReport | null;
  heatmapEnabled: boolean;
  status: AnalysisStatus;
  modelsReady: boolean;
}

function formatSigned(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(3)}`;
}

export function OcclusionLegend({
  report,
  heatmapEnabled,
  status,
  modelsReady,
}: OcclusionLegendProps) {
  const hasReport = heatmapEnabled && report !== null;
  const minDistance = report?.minSignedDistance ?? null;
  const minColor =
    minDistance !== null
      ? OCCLUSION_COLORS[classifyDistance(minDistance)]
      : OCCLUSION_COLORS.none;
  const contactVertices = report
    ? report.maxilla.collision +
      report.maxilla.contact +
      report.mandible.collision +
      report.mandible.contact
    : 0;
  const collisionVertices = report
    ? report.maxilla.collision + report.mandible.collision
    : 0;

  let statusText = 'Analiz bekleniyor';
  if (!heatmapEnabled) {
    statusText = 'Isı haritası kapalı';
  } else if (!modelsReady) {
    statusText = 'İki çene bekleniyor';
  } else if (status === 'running') {
    statusText = 'Hesaplanıyor';
  } else if (status === 'ready') {
    statusText = 'Analiz hazır';
  }

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center sm:inset-x-5 sm:bottom-4">
      <div className="pointer-events-auto w-full max-w-5xl rounded-2xl border border-white/[0.08] bg-[#050c13]/95 px-3 py-2.5 shadow-[0_22px_90px_-25px_rgba(0,0,0,0.95)] sm:px-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex shrink-0 items-center gap-2">
            <Activity size={11} className="text-teal-300" />
            <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-400">
              Oklüzal mesafe
            </span>
            <span className="font-mono text-[9px] text-slate-600">mm</span>
          </div>

          <div className="hidden h-4 w-px bg-white/[0.07] sm:block" />

          {LEGEND_BANDS.map((entry) => {
            const color = OCCLUSION_COLORS[entry.band];
            return (
              <div key={entry.band} className="flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-[2px]"
                  style={{
                    backgroundColor: color,
                    boxShadow: `0 0 9px ${color}66`,
                  }}
                />
                <span className="font-mono text-[9px] text-slate-300">{entry.range}</span>
                <span className="text-[9px] text-slate-500">{entry.label}</span>
              </div>
            );
          })}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-white/[0.06] pt-2 text-[9px]">
          {hasReport ? (
            <>
              <span className="flex items-center gap-1.5">
                <span className="text-slate-500">En yakın</span>
                <span
                  className="font-mono text-[10px] font-medium"
                  style={{ color: minColor }}
                >
                  {minDistance !== null ? formatSigned(minDistance) : '—'} mm
                </span>
              </span>
              <span className="hidden h-3 w-px bg-white/[0.07] sm:block" />
              <span>
                <span className="font-mono text-slate-200">{contactVertices}</span>{' '}
                <span className="text-slate-500">temaslı vertex</span>
              </span>
              <span>
                <span className="font-mono text-slate-200">{collisionVertices}</span>{' '}
                <span className="text-slate-500">çakışan</span>
              </span>
              <span className="ml-auto flex items-center gap-2 text-slate-500">
                <span className="font-mono text-[9px] text-slate-600">
                  {report.vertexCount.toLocaleString('tr-TR')} vertex
                </span>
                <span className="h-3 w-px bg-white/[0.07]" />
                <span className="font-mono text-[9px] text-slate-600">
                  {Math.round(report.durationMs)} ms · BVH
                </span>
              </span>
            </>
          ) : (
            <span className="flex items-center gap-1.5 text-slate-500">
              {heatmapEnabled ? (
                status === 'running' ? (
                  <Loader2 size={10} className="animate-spin text-teal-300" />
                ) : (
                  <Activity size={10} className="text-slate-600" />
                )
              ) : (
                <EyeOff size={10} className="text-slate-600" />
              )}
              {statusText}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
