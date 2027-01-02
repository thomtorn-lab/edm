import type { ReactNode } from "react";
import Link from "next/link";
import type { ArtistAlertsTotals } from "@/db/siteAnalytics";
import { change, PERIOD_DAYS, type AnalyticsPeriod, type DateRange } from "@/lib/siteAnalytics/period";
import { totals, type Breakdown, type Comparison, type ContentStats, type DailyPoint, type GroupStat, type Loaded, type TrafficReport } from "@/lib/siteAnalytics/report";

/**
 * The /admin/analytics page body (read-only). Labels follow Vercel's method:
 * its visitor identifier is reset every day, so visitors are "daily visitors"
 * added up over the period, never unique people.
 */

/** Vercel's own deep link: opens the project's Analytics after choosing team and project. */
export const VERCEL_DASHBOARD_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%5Bproject%5D%2Fanalytics&title=Go+to+Analytics";

/** Fewer views or events than this and the row is marked: differences are mostly chance. */
const FEW_VIEWS = 30;
const FEW_EVENTS = 3;
const VISIBLE_ROWS = 10;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const int = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const dec = (digits: number) => new Intl.NumberFormat("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

function rangeLabel(range: DateRange): string {
  return `${dayFormat.format(range.start)} – ${dayFormat.format(new Date(range.end.getTime() - 1))}`;
}

function signed(value: number, format: Intl.NumberFormat = int): string {
  const text = format.format(Math.abs(value));
  return Number(text.replace(/,/g, "")) === 0 ? "±0" : `${value > 0 ? "+" : "−"}${text}`;
}

function changeText(current: number, previous: number): string {
  const c = change(current, previous);
  return `${signed(c.difference)}${c.percent === null ? "" : ` (${signed(c.percent)}%)`}`;
}

function countryLabel(code: string): string {
  if (!code) return "Unknown";
  try {
    return countryNames.of(code) ?? code;
  } catch {
    return code;
  }
}

const DEVICE_LABEL: Record<string, string> = { mobile: "Mobile", desktop: "Desktop", tablet: "Tablet" };

function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="mt-12 scroll-mt-20">
      <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
      {intro && <p className="mt-1 text-xs text-text-secondary">{intro}</p>}
      {children}
    </section>
  );
}

function Block({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-6 min-w-0">
      <h3 className="text-xs font-semibold text-text-secondary-strong">{title}</h3>
      {note && <p className="mt-1 text-xs text-text-tertiary">{note}</p>}
      <div className="mt-2">{children}</div>
    </div>
  );
}

function Unavailable({ reason }: { reason: string }) {
  return <p className="text-xs text-status-warn">Not available: {reason}.</p>;
}

function Show<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  return loaded.ok ? children(loaded.data) : <Unavailable reason={loaded.reason} />;
}

function Kpi({ label, value, previous, delta, note }: { label: string; value: string; previous: string | null; delta: string | null; note: string }) {
  return (
    <div className="rounded-md border border-border-strong px-3 py-3">
      <dt className="text-xs font-semibold text-text-secondary">{label}</dt>
      <dd className="mt-1">
        <span className="block text-2xl font-semibold text-text-primary">{value}</span>
        <span className="mt-1 block text-xs text-text-secondary-strong">{delta ?? "No comparison"}</span>
        {previous !== null && <span className="block text-xs text-text-tertiary">Previous period: {previous}</span>}
        <span className="mt-1.5 block text-xs text-text-tertiary">{note}</span>
      </dd>
    </div>
  );
}

const TH = "py-1.5 pr-3 text-left font-semibold text-text-tertiary last:pr-0";
const TD = "py-1.5 pr-3 align-top text-text-secondary last:pr-0";
const NUM = "text-right tabular-nums whitespace-nowrap";

interface Column {
  label: string;
  numeric?: boolean;
}

function Table({ caption, columns, rows }: { caption: string; columns: Column[]; rows: { key: string; cells: ReactNode[] }[] }) {
  if (rows.length === 0) return <p className="text-xs text-text-secondary">Nothing in this period.</p>;
  const table = (part: typeof rows) => (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border-strong">
            {columns.map((c) => (
              <th key={c.label} scope="col" className={`${TH} ${c.numeric ? "!text-right" : ""}`}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {part.map((r) => (
            <tr key={r.key} className="border-b border-border last:border-b-0">
              {r.cells.map((cell, i) => (
                <td key={columns[i].label} className={`${TD} ${columns[i].numeric ? NUM : "break-words"}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  if (rows.length <= VISIBLE_ROWS) return table(rows);
  return (
    <>
      {table(rows.slice(0, VISIBLE_ROWS))}
      <details className="mt-1">
        <summary className="cursor-pointer py-1.5 text-xs text-text-secondary hover:text-text-primary">Show the other {rows.length - VISIBLE_ROWS}</summary>
        {table(rows.slice(VISIBLE_ROWS))}
      </details>
    </>
  );
}

function BreakdownTable({ caption, heading, data, total, comparable, label }: { caption: string; heading: string; data: Breakdown; total: number | null; comparable: boolean; label: (value: string) => string }) {
  const all = total ?? data.rows.reduce((sum, r) => sum + r.current, data.currentOthers);
  const columns: Column[] = [{ label: heading }, { label: "Page views", numeric: true }, { label: "Share", numeric: true }];
  if (comparable) columns.push({ label: "Change", numeric: true });
  const share = (n: number) => (all > 0 ? `${dec(1).format((n / all) * 100)}%` : "–");
  return (
    <>
      <Table
        caption={caption}
        columns={columns}
        rows={data.rows.map((r) => ({
          key: r.value,
          cells: [label(r.value), int.format(r.current), share(r.current), ...(comparable ? [r.previous === null ? "Unknown" : changeText(r.current, r.previous)] : [])],
        }))}
      />
      {data.currentOthers > 0 && <p className="mt-1 text-xs text-text-tertiary">Plus {int.format(data.currentOthers)} page views outside the 100 largest.</p>}
    </>
  );
}

const CHART = { width: 720, height: 130, top: 2, bottom: 1 };

function DailyChart({ data, comparable }: { data: Comparison<DailyPoint[]>; comparable: boolean }) {
  const { current, previous } = data;
  const max = Math.max(1, ...current.map((d) => d.pageViews), ...(comparable ? previous.map((d) => d.pageViews) : []));
  const slot = CHART.width / current.length;
  const barWidth = Math.min(24, slot - Math.min(2, slot * 0.25));
  const base = CHART.height - CHART.bottom;
  const y = (v: number) => base - (v / max) * (base - CHART.top);
  const x = (i: number) => (i + 0.5) * slot;
  const label = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));
  return (
    <figure>
      {comparable && (
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-accent" />This period</span>
          <span className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 bg-text-secondary" />Previous period</span>
        </div>
      )}
      <p className="text-xs text-text-tertiary">{int.format(max)}</p>
      <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} role="img" aria-label="Page views per day; the same numbers are in the table below" className="w-full">
        <line x1="0" x2={CHART.width} y1={y(max)} y2={y(max)} className="stroke-border" />
        <line x1="0" x2={CHART.width} y1={base} y2={base} className="stroke-border-strong" />
        {current.map((d, i) => {
          const h = base - y(d.pageViews);
          const r = Math.min(4, barWidth / 2, h);
          const left = x(i) - barWidth / 2;
          return (
            <g key={d.day} className="group">
              <title>{`${label(d.day)}: ${int.format(d.pageViews)} page views, ${int.format(d.visitors)} daily visitors${comparable ? ` (previous period, ${label(previous[i].day)}: ${int.format(previous[i].pageViews)} page views)` : ""}`}</title>
              <rect x={i * slot} y="0" width={slot} height={CHART.height} fill="transparent" />
              {h > 0 && (
                <path d={`M${left},${base} v${-(h - r)} q0,${-r} ${r},${-r} h${barWidth - 2 * r} q${r},0 ${r},${r} v${h - r} z`} className="fill-accent group-hover:fill-accent-strong" />
              )}
            </g>
          );
        })}
        {comparable && <polyline points={previous.map((d, i) => `${x(i)},${y(d.pageViews)}`).join(" ")} fill="none" strokeWidth="2" strokeLinejoin="round" className="pointer-events-none stroke-text-secondary" />}
      </svg>
      <div className="flex justify-between text-xs text-text-tertiary">
        <span>{label(current[0].day)}</span>
        <span>{label(current[current.length - 1].day)}</span>
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer py-1.5 text-xs text-text-secondary hover:text-text-primary">Show as table</summary>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <caption className="sr-only">Page views and daily visitors per day</caption>
            <thead>
              <tr className="border-b border-border-strong">
                <th scope="col" className={TH}>Day</th>
                <th scope="col" className={`${TH} !text-right`}>Page views</th>
                <th scope="col" className={`${TH} !text-right`}>Daily visitors</th>
              </tr>
            </thead>
            <tbody>
              {current.map((d) => (
                <tr key={d.day} className="border-b border-border last:border-b-0">
                  <td className={TD}>{label(d.day)}</td>
                  <td className={`${TD} ${NUM}`}>{int.format(d.pageViews)}</td>
                  <td className={`${TD} ${NUM}`}>{int.format(d.visitors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function WeekdayHours({ matrix }: { matrix: number[][] }) {
  const max = Math.max(1, ...matrix.flat());
  return (
    <>
      <table className="w-full table-fixed border-separate border-spacing-px text-[10px] text-text-tertiary sm:border-spacing-0.5">
        <caption className="sr-only">Page views by weekday and hour</caption>
        <thead>
          <tr>
            <th scope="col" className="w-8 text-left font-normal"><span className="sr-only">Weekday</span></th>
            {matrix[0].map((_, hour) => (
              <th key={hour} scope="col" className="text-left font-normal">
                {hour % 3 === 0 ? hour : <span className="sr-only">{hour}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.map((hours, day) => (
            <tr key={WEEKDAYS[day]}>
              <th scope="row" className="text-left font-normal">{WEEKDAYS[day]}</th>
              {hours.map((views, hour) => (
                <td key={hour} title={`${WEEKDAYS[day]} ${String(hour).padStart(2, "0")}:00–${String(hour).padStart(2, "0")}:59: ${int.format(views)} page views`} className="relative h-5 overflow-hidden rounded-sm bg-surface-2 p-0">
                  <span aria-hidden className="absolute inset-0 bg-accent" style={{ opacity: views / max }} />
                  <span className="sr-only">{views}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-xs text-text-tertiary">Stronger colour means more page views; the strongest is {int.format(max)}.</p>
    </>
  );
}

function GroupTable({ caption, heading, stats, comparable }: { caption: string; heading: string; stats: GroupStat[]; comparable: boolean }) {
  const columns: Column[] = [
    { label: heading },
    { label: "Events", numeric: true },
    { label: "Event-days", numeric: true },
    { label: "Views", numeric: true },
    { label: "Views per event per day", numeric: true },
  ];
  if (comparable) columns.push({ label: "Same, previous period", numeric: true }, { label: "Change in total views", numeric: true });
  const rate = (r: number | null) => (r === null ? "–" : dec(2).format(r));
  return (
    <Table
      caption={caption}
      columns={columns}
      rows={stats.map((g) => ({
        key: g.label,
        cells: [
          <>
            {g.label}
            {(g.events < FEW_EVENTS || g.views < FEW_VIEWS) && <span className="text-text-tertiary"> · few data</span>}
          </>,
          int.format(g.events),
          int.format(g.eventDays),
          int.format(g.views),
          rate(g.rate),
          ...(comparable ? [g.previousEvents < FEW_EVENTS || g.previousViews < FEW_VIEWS ? "Few data" : rate(g.previousRate), changeText(g.views, g.previousViews)] : []),
        ],
      }))}
    />
  );
}

function ContentSection({ traffic, content, comparable }: { traffic: TrafficReport; content: ContentStats | null; comparable: boolean }) {
  return (
    <Section
      id="content"
      title="Content"
      intro="Views are visits to a page on this site. A click on Event or Tickets directly in the event list is not measured, so interest in an event can be higher than its views."
    >
      <Block title="Most viewed pages">
        <Show loaded={traffic.pages}>
          {(data) => <BreakdownTable caption="Most viewed pages" heading="Page" data={data} total={null} comparable={comparable} label={(v) => v || "Unknown"} />}
        </Show>
      </Block>
      {!traffic.eventPages.ok && (
        <Block title="Events, genres and venues">
          <Unavailable reason={traffic.eventPages.reason} />
        </Block>
      )}
      {content && (
        <>
          <Block title="Events" note={`Published events listed at some point in this period: ${int.format(content.events.length)}. An event added late has had fewer days to be seen.`}>
            <Table
              caption="Event page views"
              columns={[{ label: "Event" }, { label: "Listed days", numeric: true }, { label: "Views", numeric: true }, ...(comparable ? [{ label: "Change", numeric: true }] : [])]}
              rows={content.events.map((e) => ({
                key: e.slug,
                cells: [
                  <>
                    <Link href={`/events/${e.slug}`} className="text-text-primary underline decoration-dotted underline-offset-2">{e.title}</Link>
                    <span className="block text-text-tertiary">{e.venueName}</span>
                  </>,
                  int.format(Math.max(1, e.daysListed)),
                  int.format(e.views),
                  ...(comparable ? [e.previousDaysListed > 0 ? changeText(e.views, e.previousViews) : "New"] : []),
                ],
              }))}
            />
          </Block>
          <Block
            title="Genres"
            note="Views per event per day is the fair comparison: views divided by the number of events and the days each was listed (event-days). An event with two genres counts under both."
          >
            <GroupTable caption="Event page views by genre" heading="Genre" stats={content.genres} comparable={comparable} />
          </Block>
          <Block title="Venues" note="Views of the venue's event pages, not of its venue page. Compared in the same way as genres.">
            <GroupTable caption="Event page views by venue" heading="Venue" stats={content.venues} comparable={comparable} />
          </Block>
          <p className="mt-4 text-xs text-text-tertiary">
            “Few data” marks fewer than {FEW_EVENTS} events or {FEW_VIEWS} views, where differences are mostly chance. {int.format(content.attributedViews)} of {int.format(content.eventPageViews)} event-page views belong to these
            events; the rest are events that were already over, no longer published, or could not be read one by one.
          </p>
        </>
      )}
    </Section>
  );
}

function TrafficSections({ traffic, content, period }: { traffic: TrafficReport; content: ContentStats | null; period: AnalyticsPeriod }) {
  const comparable = period.trafficComparable;
  const daily = traffic.daily.ok ? traffic.daily.data : null;
  const total = daily ? totals(daily.current).pageViews : null;
  return (
    <>
      <Section id="overview" title="Overview">
        <div className="mt-3">
          <Show loaded={traffic.daily}>
            {(data) => {
              const now = totals(data.current);
              const before = totals(data.previous);
              const ratio = (r: number | null) => (r === null ? "–" : dec(2).format(r));
              return (
                <dl className="grid gap-3 sm:grid-cols-3">
                  <Kpi
                    label="Daily visitors, added up"
                    value={int.format(now.visitors)}
                    previous={comparable ? int.format(before.visitors) : null}
                    delta={comparable ? changeText(now.visitors, before.visitors) : null}
                    note="Each day's visitors added together. Someone who visits on three days counts three times."
                  />
                  <Kpi
                    label="Page views"
                    value={int.format(now.pageViews)}
                    previous={comparable ? int.format(before.pageViews) : null}
                    delta={comparable ? changeText(now.pageViews, before.pageViews) : null}
                    note="Pages opened on the public site. Admin pages are left out."
                  />
                  <Kpi
                    label="Page views per daily visitor"
                    value={ratio(now.pageViewsPerVisitor)}
                    previous={comparable ? ratio(before.pageViewsPerVisitor) : null}
                    delta={comparable && now.pageViewsPerVisitor !== null && before.pageViewsPerVisitor !== null ? signed(now.pageViewsPerVisitor - before.pageViewsPerVisitor, dec(2)) : null}
                    note="Per visitor per day, not per session."
                  />
                </dl>
              );
            }}
          </Show>
        </div>
        <p className="mt-3 text-xs text-text-tertiary">
          Returning visitors and average session duration can&rsquo;t be measured: Vercel resets its visitor identifier every day and doesn&rsquo;t provide session length. Bounce rate is only in Vercel&rsquo;s own dashboard, linked above.
        </p>
      </Section>

      <Section id="traffic" title="Traffic">
        <Block title="Page views per day">
          <Show loaded={traffic.daily}>{(data) => <DailyChart data={data} comparable={comparable} />}</Show>
        </Block>
        <Block title="Weekday and time of day" note="Page views in this period, Copenhagen time.">
          <Show loaded={traffic.weekdayHours}>{(matrix) => <WeekdayHours matrix={matrix} />}</Show>
        </Block>
        <Block title="Traffic sources" note="The site a visitor came from. Email links, including Artist Alerts, and some apps send no source and count as direct.">
          <Show loaded={traffic.sources}>
            {(data) => <BreakdownTable caption="Page views by traffic source" heading="Source" data={data} total={total} comparable={comparable} label={(v) => v || "Direct or unknown"} />}
          </Show>
        </Block>
        <div className="grid gap-x-8 sm:grid-cols-2">
          <Block title="Countries">
            <Show loaded={traffic.countries}>
              {(data) => <BreakdownTable caption="Page views by country" heading="Country" data={data} total={total} comparable={comparable} label={countryLabel} />}
            </Show>
          </Block>
          <Block title="Devices">
            <Show loaded={traffic.devices}>
              {(data) => <BreakdownTable caption="Page views by device" heading="Device" data={data} total={total} comparable={comparable} label={(v) => DEVICE_LABEL[v] ?? (v || "Unknown")} />}
            </Show>
          </Block>
        </div>
      </Section>

      <ContentSection traffic={traffic} content={content} comparable={comparable} />
    </>
  );
}

export default function AnalyticsReport({
  period,
  traffic,
  content,
  artistAlerts,
}: {
  period: AnalyticsPeriod;
  /** Null when the connection to Vercel has not been set up. */
  traffic: TrafficReport | null;
  content: ContentStats | null;
  artistAlerts: ArtistAlertsTotals;
}) {
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <nav aria-label="Period" className="flex gap-2">
          {PERIOD_DAYS.map((days) => (
            <Link
              key={days}
              href={`/admin/analytics?days=${days}`}
              aria-current={days === period.days ? "page" : undefined}
              className={`rounded border px-3 py-1.5 text-xs font-semibold ${days === period.days ? "border-accent text-accent-strong" : "border-border-strong text-text-secondary hover:text-text-primary"}`}
            >
              {days} days
            </Link>
          ))}
        </nav>
        <a href={VERCEL_DASHBOARD_URL} target="_blank" rel="noopener noreferrer" className="text-xs text-text-secondary-strong underline underline-offset-2 hover:text-text-primary">
          Full dashboard and bounce rate in Vercel ↗<span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
      <p className="mt-3 text-xs text-text-secondary">
        {rangeLabel(period.current)}, compared with {rangeLabel(period.previous)}. Whole days in UTC; today is not included.
      </p>

      <div className="mt-4 rounded-md border border-border-strong px-3 py-2.5 text-xs text-text-secondary">
        <p>
          <strong className="font-semibold text-text-primary">Traffic covers only visitors who allowed statistics.</strong> Everyone who declined, or didn&rsquo;t answer, is missing, so the real numbers are higher. How many are missing is not known.
        </p>
        {!period.trafficComparable && (
          <p className="mt-1.5 text-status-warn">
            {period.currentMixesMethods
              ? "Part of this period is from before 31 Oct 2026, when everyone was counted. Traffic is therefore not comparable, and no change is shown."
              : "The previous period includes days from before 31 Oct 2026, when everyone was counted. No change is shown for traffic."}
          </p>
        )}
      </div>

      <nav aria-label="Analytics sections" className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        {traffic && (
          <>
            <a href="#overview" className="hover:text-text-primary">Overview</a>
            <a href="#traffic" className="hover:text-text-primary">Traffic</a>
            <a href="#content" className="hover:text-text-primary">Content</a>
          </>
        )}
        <a href="#artist-alerts" className="hover:text-text-primary">Artist Alerts</a>
      </nav>

      {traffic ? (
        <TrafficSections traffic={traffic} content={content} period={period} />
      ) : (
        <Section id="overview" title="Overview, traffic and content">
          <p className="mt-2 text-xs text-status-warn">
            Not connected to Vercel yet. These numbers appear when VERCEL_ANALYTICS_TOKEN and VERCEL_ANALYTICS_PROJECT_ID are set. Until then, use Vercel&rsquo;s own dashboard above.
          </p>
        </Section>
      )}

      <Section id="artist-alerts" title="Artist Alerts" intro="Totals from our own database, for all subscribers regardless of statistics consent. No names or addresses.">
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          <Kpi
            label="Confirmed in this period"
            value={int.format(artistAlerts.confirmed.current)}
            previous={int.format(artistAlerts.confirmed.previous)}
            delta={changeText(artistAlerts.confirmed.current, artistAlerts.confirmed.previous)}
            note="Still subscribed today. Anyone who unsubscribed is deleted and not counted, so earlier periods look a little lower than they were."
          />
          <Kpi label="Subscribers now" value={int.format(artistAlerts.subscribers)} previous={null} delta={`${int.format(artistAlerts.awaitingConfirmation)} more awaiting confirmation`} note="Confirmed by email. Unconfirmed signups are deleted after 7 days." />
          <Kpi
            label="Followed artists, all subscribers"
            value={int.format(artistAlerts.follows)}
            previous={null}
            delta={artistAlerts.subscribers > 0 ? `${dec(1).format(artistAlerts.follows / artistAlerts.subscribers)} per subscriber` : "No subscribers yet"}
            note="An artist followed by two people counts twice. No history is kept for this number."
          />
        </dl>
      </Section>
    </>
  );
}
