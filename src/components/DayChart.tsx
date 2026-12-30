import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  CHART_BUCKET_MINUTES,
  MS_PER_HOUR,
  MS_PER_MINUTE,
} from "../../shared/constants";
import type { DayView } from "../../shared/types";
import { addDays } from "../../worker/lib/time";
import {
  buildHeartRateChart,
  formatClock,
  todayInTimeZone,
} from "../lib/dashboard";

function formatDateHeading(date: string): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(parsed);
}

function chooseTickStep(spanMinutes: number, maxTicks: number): number {
  const steps = [15, 30, 60, 120, 180, 240, 360, 480, 720, 1440];
  for (const step of steps) {
    if (spanMinutes / step <= maxTicks) return step;
  }
  return 1440;
}

function chooseYStep(range: number): number {
  const steps = [5, 10, 20, 25, 50, 100];
  for (const step of steps) {
    if (range / step <= 5) return step;
  }
  return 100;
}

export function DayChart({
  date,
  onDateChange,
  timeZone,
  day,
  isLoading,
  isError,
  onRetry,
  serverNow,
}: {
  date: string;
  onDateChange: (date: string | null) => void;
  timeZone: string;
  day: DayView | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  serverNow: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [showTable, setShowTable] = useState(false);
  const [wholeDay, setWholeDay] = useState(false);
  const [selectedOffset, setSelectedOffset] = useState<number | null>(null);
  const hasDay = Boolean(day);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      setWidth(Math.max(280, Math.round(element.clientWidth)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasDay]);

  useEffect(() => {
    setSelectedOffset(null);
    setWholeDay(false);
  }, [date]);

  const chart = useMemo(
    () => buildHeartRateChart(day?.minutes ?? []),
    [day?.minutes],
  );

  const today = todayInTimeZone(timeZone, serverNow);
  const isToday = date === today;

  if (!day) {
    return (
      <section className="card day-chart" aria-labelledby="day-chart-title">
        <div className="day-chart__header">
          <div>
            <h2 id="day-chart-title">{isToday ? "Today" : formatDateHeading(date)}</h2>
          </div>
          <div className="day-chart__nav">
            <button
              type="button"
              className="button button--ghost button--small"
              aria-label="Previous day"
              onClick={() => onDateChange(addDays(date, -1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => onDateChange(null)}
            >
              Today
            </button>
            <button
              type="button"
              className="button button--ghost button--small"
              aria-label="Next day"
              disabled={date >= today}
              onClick={() => {
                if (date < today) onDateChange(addDays(date, 1));
              }}
            >
              Next
            </button>
          </div>
        </div>
        {isError ? (
          <div role="alert">
            <p>Couldn&apos;t load the day chart.</p>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={onRetry}
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="placeholder">
            {isLoading ? "Loading day chart…" : "No data for this day."}
          </p>
        )}
      </section>
    );
  }

  const dayStart = day.start;
  const dayEnd = day.end;
  const defaultStart = day.shift
    ? Math.max(dayStart, day.shift.start - MS_PER_HOUR)
    : dayStart;
  const defaultEnd = day.shift
    ? Math.min(dayEnd, day.shift.end + MS_PER_HOUR)
    : dayEnd;
  const wholeDayActive = wholeDay || !day.shift;
  let domainStart = dayStart;
  let domainEnd = dayEnd;
  if (!wholeDayActive) {
    const widenTimes: number[] = [];
    for (const span of day.spans) {
      widenTimes.push(span.start);
      if (span.end !== null) widenTimes.push(span.end);
      else if (isToday) widenTimes.push(serverNow);
    }
    for (const checkin of day.checkins) widenTimes.push(checkin.at);
    if (isToday) widenTimes.push(serverNow);
    domainStart = defaultStart;
    domainEnd = defaultEnd;
    for (const time of widenTimes) {
      const clamped = Math.max(dayStart, Math.min(dayEnd, time));
      domainStart = Math.min(domainStart, clamped);
      domainEnd = Math.max(domainEnd, clamped);
    }
  }
  if (domainEnd <= domainStart) {
    domainStart = dayStart;
    domainEnd = dayEnd;
  }
  const domainStartMin = (domainStart - dayStart) / MS_PER_MINUTE;
  const domainEndMin = Math.max(
    domainStartMin + 1,
    (domainEnd - dayStart) / MS_PER_MINUTE,
  );

  const yValues: number[] = [];
  for (const bucket of chart.buckets) {
    if (
      bucket.hr !== null &&
      bucket.offset + CHART_BUCKET_MINUTES > domainStartMin &&
      bucket.offset < domainEndMin
    ) {
      yValues.push(bucket.hr);
    }
  }
  if (day.seated) {
    yValues.push(day.seated.low, day.seated.high);
  }
  let yMin = 50;
  let yMax = 110;
  if (yValues.length > 0) {
    const min = Math.min(...yValues);
    const max = Math.max(...yValues);
    const pad = Math.max(4, (max - min) * 0.1);
    yMin = Math.floor((min - pad) / 10) * 10;
    yMax = Math.ceil((max + pad) / 10) * 10;
    if (yMax - yMin < 20) {
      const mid = (yMin + yMax) / 2;
      yMin = Math.floor((mid - 10) / 10) * 10;
      yMax = yMin + 20;
    }
  }

  const height = 276;
  const left = 38;
  const right = 12;
  const top = 26;
  const stripHeight = 16;
  const stripY = height - 42;
  const plotBottom = stripY - 16;
  const timeLabelY = height - 8;
  const plotWidth = Math.max(40, width - left - right);
  const plotHeight = Math.max(40, plotBottom - top);
  const xFor = (offsetMin: number): number =>
    left +
    ((offsetMin - domainStartMin) / (domainEndMin - domainStartMin)) *
      plotWidth;
  const yFor = (bpm: number): number =>
    top + ((yMax - bpm) / (yMax - yMin)) * plotHeight;

  const yStep = chooseYStep(yMax - yMin);
  const yTicks: number[] = [];
  for (
    let value = Math.ceil(yMin / yStep) * yStep;
    value <= yMax;
    value += yStep
  ) {
    yTicks.push(value);
  }
  if (yTicks.length === 0) yTicks.push(yMin, yMax);

  const xStep = chooseTickStep(
    domainEndMin - domainStartMin,
    width < 520 ? 4 : 6,
  );
  const xTicks: number[] = [];
  for (
    let offset = Math.ceil(domainStartMin / xStep) * xStep;
    offset <= domainEndMin;
    offset += xStep
  ) {
    xTicks.push(offset);
  }
  if (xTicks.length === 0) {
    xTicks.push(domainStartMin, domainEndMin);
  }

  const visibleBucketOffsets = chart.buckets
    .filter(
      (bucket) =>
        bucket.offset >= domainStartMin && bucket.offset <= domainEndMin,
    )
    .map((bucket) => bucket.offset);
  const snapToBucket = (offset: number): number | null => {
    if (chart.buckets.length === 0) {
      return Math.round(offset / 5) * 5;
    }
    if (visibleBucketOffsets.length === 0) return null;
    let nearest = visibleBucketOffsets[0]!;
    let distance = Math.abs(nearest - offset);
    for (const candidate of visibleBucketOffsets) {
      const next = Math.abs(candidate - offset);
      if (next < distance) {
        nearest = candidate;
        distance = next;
      }
    }
    return nearest;
  };

  const offsetFromPointer = (event: PointerEvent<SVGSVGElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return domainStartMin;
    const px = (event.clientX - rect.left) * (width / rect.width);
    const ratio = (px - left) / plotWidth;
    const clamped = Math.max(0, Math.min(1, ratio));
    return (
      domainStartMin +
      clamped * (domainEndMin - domainStartMin)
    );
  };

  const handlePointer = (event: PointerEvent<SVGSVGElement>) => {
    setSelectedOffset(snapToBucket(offsetFromPointer(event)));
  };

  const handleKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === "Escape") {
      setSelectedOffset(null);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (visibleBucketOffsets.length === 0) {
      if (chart.buckets.length > 0) {
        setSelectedOffset(null);
        return;
      }
      const base = selectedOffset ?? domainStartMin;
      const next = Math.max(
        domainStartMin,
        Math.min(
          domainEndMin,
          base + (event.key === "ArrowRight" ? 5 : -5),
        ),
      );
      setSelectedOffset(next);
      return;
    }
    const goingRight = event.key === "ArrowRight";
    if (selectedOffset === null) {
      setSelectedOffset(
        goingRight
          ? visibleBucketOffsets[0]!
          : visibleBucketOffsets[visibleBucketOffsets.length - 1]!,
      );
      return;
    }
    let index = visibleBucketOffsets.indexOf(selectedOffset);
    if (index === -1) {
      if (goingRight) {
        const next = visibleBucketOffsets.findIndex(
          (offset) => offset > selectedOffset,
        );
        index = next === -1 ? visibleBucketOffsets.length - 1 : next;
      } else {
        let previous = -1;
        for (let cursor = 0; cursor < visibleBucketOffsets.length; cursor += 1) {
          if (visibleBucketOffsets[cursor]! < selectedOffset) {
            previous = cursor;
          } else {
            break;
          }
        }
        index = previous === -1 ? 0 : previous;
      }
    } else {
      index = Math.max(
        0,
        Math.min(
          visibleBucketOffsets.length - 1,
          index + (goingRight ? 1 : -1),
        ),
      );
    }
    setSelectedOffset(visibleBucketOffsets[index]!);
  };

  const selectedBucket =
    selectedOffset === null
      ? null
      : (chart.buckets.find((bucket) => bucket.offset === selectedOffset) ??
        null);
  const selectedTime =
    selectedOffset === null
      ? null
      : dayStart + selectedOffset * MS_PER_MINUTE;
  const selectedSpan =
    selectedTime === null
      ? null
      : (day.spans.find(
          (span) =>
            selectedTime >= span.start &&
            selectedTime <= (span.end ?? Math.min(serverNow, dayEnd)),
        ) ?? null);
  const selectedX =
    selectedOffset === null
      ? null
      : xFor(Math.max(domainStartMin, Math.min(domainEndMin, selectedOffset)));

  const tooltipWidth = 124;
  const tooltipHeight = 84;
  const tooltipX =
    selectedX === null
      ? 0
      : Math.max(
          left,
          Math.min(width - right - tooltipWidth, selectedX - tooltipWidth / 2),
        );
  const tooltipY = top + 4;

  let previousLabelRight: number | null = null;
  const spanLabels = day.spans.map((span) => {
    const startMs = Math.max(span.start, dayStart);
    const endMs = span.end ?? Math.min(serverNow, dayEnd);
    const startOffset = (startMs - dayStart) / MS_PER_MINUTE;
    const endOffset = (endMs - dayStart) / MS_PER_MINUTE;
    const x1 = xFor(
      Math.max(domainStartMin, Math.min(domainEndMin, startOffset)),
    );
    const x2raw = xFor(
      Math.max(domainStartMin, Math.min(domainEndMin, endOffset)),
    );
    const x2 = Math.max(x1 + 2, x2raw);
    const spanWidth = x2 - x1;
    const label = span.kind === "block" ? "Block" : "Break";
    let showLabel = spanWidth >= 28;
    if (showLabel) {
      const center = x1 + spanWidth / 2;
      const halfWidth = label.length * 3;
      const labelLeft = center - halfWidth;
      const labelRight = center + halfWidth;
      if (
        previousLabelRight !== null &&
        labelLeft < previousLabelRight + 4
      ) {
        showLabel = false;
      } else {
        previousLabelRight = labelRight;
      }
    }
    return { span, x1, spanWidth, label, showLabel };
  });

  return (
    <section className="card day-chart" aria-labelledby="day-chart-title">
      <div className="day-chart__header">
        <div>
          <h2 id="day-chart-title">{isToday ? "Today" : formatDateHeading(date)}</h2>
          <p className="day-chart__date">{formatDateHeading(date)}</p>
        </div>
        <div className="day-chart__nav">
          <button
            type="button"
            className="button button--ghost button--small"
            aria-label="Previous day"
            onClick={() => onDateChange(addDays(date, -1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => onDateChange(null)}
          >
            Today
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            aria-label="Next day"
            disabled={date >= today}
            onClick={() => {
              if (date < today) onDateChange(addDays(date, 1));
            }}
          >
            Next
          </button>
        </div>
      </div>
      {isError && (
        <p className="notice day-chart__error" role="status">
          Couldn&apos;t refresh the day chart. Showing the last data.{" "}
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={onRetry}
          >
            Try again
          </button>
        </p>
      )}
      <div className="day-chart__canvas" ref={containerRef}>
        <svg
          className="chart-svg"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          tabIndex={0}
          aria-label={`Heart rate chart for ${date}. Use the left and right arrow keys to inspect 5-minute values.`}
          onPointerMove={handlePointer}
          onPointerDown={handlePointer}
          onPointerLeave={(event) => {
            if (document.activeElement !== event.currentTarget) {
              setSelectedOffset(null);
            }
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => setSelectedOffset(null)}
        >
          <defs>
            <clipPath id="hr-plot-clip">
              <rect
                x={left}
                y={top}
                width={plotWidth}
                height={plotHeight}
              />
            </clipPath>
          </defs>
          {yTicks.map((tick) => (
            <g key={`y-${tick}`}>
              <line
                x1={left}
                x2={left + plotWidth}
                y1={yFor(tick)}
                y2={yFor(tick)}
                className="chart-grid-line"
              />
              <text
                x={left - 6}
                y={yFor(tick) + 4}
                textAnchor="end"
                className="chart-axis-text"
              >
                {tick}
              </text>
            </g>
          ))}
          <text x={4} y={12} className="chart-axis-text">
            bpm
          </text>
          <line
            x1={left}
            x2={left}
            y1={top}
            y2={plotBottom}
            className="chart-axis-line"
          />
          <line
            x1={left}
            x2={left + plotWidth}
            y1={plotBottom}
            y2={plotBottom}
            className="chart-axis-line"
          />

          {day.seated && (
            <g>
              <rect
                x={left}
                y={yFor(day.seated.high)}
                width={plotWidth}
                height={Math.max(
                  1,
                  yFor(day.seated.low) - yFor(day.seated.high),
                )}
                className="chart-seated-band"
              />
              <text
                x={left + plotWidth - 4}
                y={Math.max(
                  top + 11,
                  yFor(day.seated.high) - 4,
                )}
                textAnchor="end"
                className="chart-seated-label"
              >
                Seated {Math.round(day.seated.low)}–{Math.round(day.seated.high)}
              </text>
            </g>
          )}

          <g clipPath="url(#hr-plot-clip)">
            {chart.segments.map((segment, index) => {
              if (segment.length === 1) {
                const point = segment[0]!;
                return (
                  <circle
                    key={`hr-dot-${index}`}
                    cx={xFor(point.offset)}
                    cy={yFor(point.hr as number)}
                    r={2.5}
                    className="chart-hr-dot"
                  />
                );
              }
              const path = segment
                .map(
                  (point, pointIndex) =>
                    `${pointIndex === 0 ? "M" : "L"} ${xFor(point.offset)} ${yFor(point.hr as number)}`,
                )
                .join(" ");
              return (
                <path key={`hr-${index}`} d={path} className="chart-hr-line" />
              );
            })}
          </g>
          {chart.segments.length === 0 && (
            <text
              x={left + plotWidth / 2}
              y={top + plotHeight / 2}
              textAnchor="middle"
              className="chart-empty"
            >
              No heart rate data for this day.
            </text>
          )}

          <rect
            x={left}
            y={stripY}
            width={plotWidth}
            height={stripHeight}
            rx={3}
            className="chart-strip-bg"
          />
          {spanLabels.map(({ span, x1, spanWidth, label, showLabel }) => (
            <g key={span.id}>
              <rect
                x={x1}
                y={stripY}
                width={spanWidth}
                height={stripHeight}
                rx={2}
                className={
                  span.kind === "block"
                    ? "chart-span-block"
                    : "chart-span-break"
                }
              >
                <title>{label}</title>
              </rect>
              {showLabel && (
                <text
                  x={x1 + spanWidth / 2}
                  y={stripY - 4}
                  textAnchor="middle"
                  className="chart-span-label"
                >
                  {label}
                </text>
              )}
            </g>
          ))}
          {day.checkins.map((checkin, index) => {
            const offset = (checkin.at - dayStart) / MS_PER_MINUTE;
            const cx = xFor(
              Math.max(domainStartMin, Math.min(domainEndMin, offset)),
            );
            const cy = stripY + stripHeight / 2;
            return (
              <g key={checkin.id}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={6}
                  className="chart-checkin-circle"
                />
                <text
                  x={cx}
                  y={cy + 3}
                  textAnchor="middle"
                  className="chart-checkin-text"
                >
                  {checkin.focus}
                </text>
                <title>
                  Check-in {index + 1}: focus {checkin.focus}
                </title>
              </g>
            );
          })}

          {xTicks.map((tick, index) => {
            const tickX = xFor(tick);
            const label = formatClock(
              dayStart + tick * MS_PER_MINUTE,
              timeZone,
            );
            const anchor =
              index === 0 && tickX < left + 16
                ? "start"
                : index === xTicks.length - 1 && tickX > left + plotWidth - 16
                  ? "end"
                  : "middle";
            return (
              <text
                key={`x-${tick}`}
                x={tickX}
                y={timeLabelY}
                textAnchor={anchor}
                className="chart-axis-text"
              >
                {label}
              </text>
            );
          })}

          {selectedX !== null &&
            selectedOffset !== null &&
            selectedTime !== null && (
              <g>
                <line
                  x1={selectedX}
                  x2={selectedX}
                  y1={top}
                  y2={stripY + stripHeight}
                  className="chart-crosshair"
                />
                <rect
                  x={tooltipX}
                  y={tooltipY}
                  width={tooltipWidth}
                  height={tooltipHeight}
                  rx={4}
                  className="chart-tooltip-box"
                />
                <text
                  x={tooltipX + 8}
                  y={tooltipY + 16}
                  className="chart-tooltip-text chart-tooltip-time"
                >
                  {formatClock(selectedTime, timeZone)}
                </text>
                <text
                  x={tooltipX + 8}
                  y={tooltipY + 32}
                  className="chart-tooltip-text"
                >
                  {selectedBucket?.hr !== null &&
                  selectedBucket?.hr !== undefined
                    ? `${Math.round(selectedBucket.hr)} bpm`
                    : "No heart rate"}
                </text>
                <text
                  x={tooltipX + 8}
                  y={tooltipY + 48}
                  className="chart-tooltip-text"
                >
                  {selectedBucket?.steps !== null &&
                  selectedBucket?.steps !== undefined
                    ? `${selectedBucket.steps} steps`
                    : "No steps"}
                </text>
                <text
                  x={tooltipX + 8}
                  y={tooltipY + 64}
                  className="chart-tooltip-text"
                >
                  {selectedSpan
                    ? selectedSpan.kind === "block"
                      ? "Block"
                      : "Break"
                    : "No block or break"}
                </text>
              </g>
            )}
        </svg>
      </div>
      <div className="chart-legend" aria-label="Chart legend">
        <span className="chart-legend__item">
          <span className="chart-legend__line" aria-hidden="true" />
          Heart rate
        </span>
        <span className="chart-legend__item">
          <span className="chart-legend__band" aria-hidden="true" />
          Seated range
        </span>
        <span className="chart-legend__item">
          <span className="chart-legend__block" aria-hidden="true" />
          Block
        </span>
        <span className="chart-legend__item">
          <span className="chart-legend__break" aria-hidden="true" />
          Break
        </span>
        <span className="chart-legend__item">
          <span className="chart-legend__checkin" aria-hidden="true">
            4
          </span>
          Check-in
        </span>
      </div>
      <div className="chart-table-control">
        <button
          type="button"
          className={
            wholeDayActive
              ? "button button--primary button--small"
              : "button button--ghost button--small"
          }
          aria-pressed={wholeDayActive}
          disabled={!day.shift}
          onClick={() => setWholeDay((value) => !value)}
        >
          Whole day
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          aria-expanded={showTable}
          onClick={() => setShowTable((value) => !value)}
        >
          {showTable ? "Hide table" : "Show as table"}
        </button>
      </div>
      {showTable && (
        <div className="chart-table-wrap">
          <table className="chart-table">
            <caption>5-minute values for {formatDateHeading(date)}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Heart rate</th>
                <th scope="col">Steps</th>
              </tr>
            </thead>
            <tbody>
              {chart.buckets.length === 0 ? (
                <tr>
                  <td colSpan={3}>No minute data for this day.</td>
                </tr>
              ) : (
                chart.buckets.map((bucket) => (
                  <tr key={bucket.offset}>
                    <th scope="row">
                      {formatClock(
                        dayStart + bucket.offset * MS_PER_MINUTE,
                        timeZone,
                      )}
                    </th>
                    <td>
                      {bucket.hr !== null
                        ? `${Math.round(bucket.hr)} bpm`
                        : "—"}
                    </td>
                    <td>
                      {bucket.steps !== null
                        ? `${bucket.steps}`
                        : "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
