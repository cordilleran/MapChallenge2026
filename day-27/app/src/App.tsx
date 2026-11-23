import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyRound, Maximize, Minimize, Minus, Moon, Pause, PanelBottomClose, PanelBottomOpen, Play, Plus, RotateCcw, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { ResponsiveStrips } from "@/charts/Strips";
import { key, loadGauges, longDate, normalPerDay, risesPerDay, type Gauge, type GaugeData } from "@/data";
import { loadBasemap, type Basemap } from "@/map/basemap";
import { ResponsiveHydroMap, type FlowMode, type Mode, type ZoomCmd } from "@/map/HydroMap";
import { GaugeCard } from "@/map/GaugeCard";
import { BasinCard } from "@/map/BasinCard";
import { Legend } from "@/map/Legend";
import { BASES, INKS, type BaseKey, type Theme } from "@/map/palette";

// URL state, so a view can be linked:
// ?base=rivers&day=15&mode=normal&flow=mean&theme=dark&gauge=BC-08MF005&at=-121.6,49.3,4&view=full
// day counts from 1 November (15 = 15 November, 31 = 1 December).
const params = new URLSearchParams(location.search);
const at = params.get("at")?.split(",").map(Number);
const initialAt = at && at.length === 3 && at.every(Number.isFinite) ? (at as [number, number, number]) : null;
const initialTheme = (): Theme =>
  params.get("theme") === "dark" || (params.get("theme") !== "light" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
const embedded = window.self !== window.top;

const Radio = <T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { key: T; label: string; title?: string }[]; onChange: (v: T) => void }) => (
  <div role="radiogroup" aria-label={label} className="inline-flex rounded-sm border bg-background/80">
    {options.map((o) => (
      <button key={o.key} role="radio" aria-checked={value === o.key} title={o.title}
        className={`px-2.5 py-1 font-mono text-xs ${value === o.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
        onClick={() => onChange(o.key)}>{o.label}</button>
    ))}
  </div>
);

export default function App() {
  const [data, setData] = useState<GaugeData | null>(null);
  const [base, setBase] = useState<Basemap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(Math.max(0, (Number(params.get("day")) || 15) - 1));
  const [playing, setPlaying] = useState(false);
  const [baseKey, setBaseKey] = useState<BaseKey>((BASES.find((b) => b.key === params.get("base"))?.key) ?? "relief");
  const [mode, setMode] = useState<Mode>(params.get("mode") === "normal" ? "normal" : "rise");
  const [flowMode, setFlowMode] = useState<FlowMode>(params.get("flow") === "mean" ? "mean" : "today");
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [hover, setHover] = useState<{ g: Gauge; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<Gauge | null>(null);
  const [zoomCmd, setZoomCmd] = useState<ZoomCmd>({ n: 0, kind: "reset" });
  const [full, setFull] = useState(params.get("view") === "full");
  const [hud, setHud] = useState(true);
  const [view, setView] = useState<[number, number, number] | null>(initialAt);
  const [basinHover, setBasinHover] = useState<number | null>(null);
  const [basinPick, setBasinPick] = useState<number | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shell = useRef<HTMLDivElement>(null);

  useEffect(() => {
    Promise.all([loadGauges(), loadBasemap()])
      .then(([g, b]) => {
        setData(g); setBase(b);
        setDay((d) => Math.min(g.days - 1, d));
        const want = params.get("gauge");
        if (want) setSelected(g.gauges.find((x) => key(x) === want) ?? null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);

  // Inside the day page's iframe, report the page height so the iframe fits it (no scroll inside a scroll)
  useEffect(() => {
    if (!embedded || full) return;
    // the root's own height: the document's scrollHeight never drops below the frame's current height
    const root = document.getElementById("root")!;
    const post = () => window.parent.postMessage({ day27Height: Math.ceil(root.getBoundingClientRect().height) + 8 }, location.origin);
    const ro = new ResizeObserver(post);
    ro.observe(root);
    post();
    return () => ro.disconnect();
  }, [full]);

  // URL, at most every 250 ms (a synchronous replaceState on every slider step cost frames in Firefox)
  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams({ base: baseKey, day: String(day + 1) });
      if (mode === "normal") q.set("mode", "normal");
      if (flowMode === "mean") q.set("flow", "mean");
      if (theme === "dark") q.set("theme", "dark");
      if (selected) q.set("gauge", key(selected));
      if (view && (view[2] > 1.01)) q.set("at", view.join(","));
      if (full) q.set("view", "full");
      history.replaceState(null, "", `?${q}`);
    }, 250);
    return () => clearTimeout(t);
  }, [baseKey, day, mode, flowMode, theme, selected, view, full]);

  useEffect(() => {
    if (!playing || !data) return;
    const t = setInterval(() => setDay((d) => (d >= data.days - 1 ? 0 : d + 1)), 650);
    return () => clearInterval(t);
  }, [playing, data]);

  // Full screen: the Fullscreen API where there is one, a fixed overlay otherwise (and for ?view=full links)
  const toggleFull = useCallback(() => {
    const el = shell.current;
    if (!full) {
      // Inside the day page without element full screen (iPhone Safari), a fixed layer would be clipped to the
      // frame, so open the map's own page as the dashboard instead.
      if (embedded && !(document.fullscreenEnabled && el?.requestFullscreen)) {
        const q = new URLSearchParams(location.search);
        q.set("view", "full");
        window.open(`${location.pathname}?${q}`, "_top");
        return;
      }
      setFull(true);
      el?.requestFullscreen?.().catch(() => undefined);
    } else {
      setFull(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    }
  }, [full]);
  useEffect(() => {
    const on = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  // Keys: left and right arrows step the day, Space plays. Window-wide in full screen; on the page, when the map has focus.
  const onKey = useCallback((e: KeyboardEvent | React.KeyboardEvent) => {
    if (!data || (e.target as HTMLElement).closest("input, button, select, [role=slider]")) return;
    if (e.key === "ArrowRight") { e.preventDefault(); setPlaying(false); setDay((d) => Math.min(data.days - 1, d + 1)); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setPlaying(false); setDay((d) => Math.max(0, d - 1)); }
    else if (e.key === " ") { e.preventDefault(); setPlaying((p) => !p); }
    else if (e.key === "Escape" && full && !document.fullscreenElement) setFull(false);
  }, [data, full]);
  useEffect(() => {
    if (!full) return;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onKey]);

  const rises = useMemo(() => (data ? risesPerDay(data.gauges, data.days) : []), [data]);
  const normal = useMemo(() => (data ? normalPerDay(data.gauges, data.days) : []), [data]);
  const inks = INKS[theme];
  const card = selected ?? hover?.g ?? null;
  const zoom = (kind: ZoomCmd["kind"]) => setZoomCmd((z) => ({ n: z.n + 1, kind }));
  const pickDay = useCallback((i: number) => { setPlaying(false); setDay(i); }, []);
  const onSelect = useCallback((g: Gauge | null) => setSelected(g), []);
  const onHover = useCallback((h: { g: Gauge; x: number; y: number } | null) => setHover(h), []);
  const onBasin = useCallback((id: number | null, pick: boolean) => {
    if (pick) setBasinPick((b) => (b === id ? null : id)); else setBasinHover(id);
  }, []);
  useEffect(() => { if (baseKey !== "watersheds") { setBasinPick(null); setBasinHover(null); } }, [baseKey]);
  const basinShown = baseKey === "watersheds" ? basinPick ?? basinHover : null;

  // Find a gauge: a search box over every gauge name and id (the keyboard and screen-reader route to the cards;
  // the map itself needs a pointer). The browser's list filters as you type; Enter takes the first match.
  const entries = useMemo(() => (data ? [...data.gauges].sort((a, b) => a.name.localeCompare(b.name))
    .map((g) => ({ g, label: `${g.name.replace(/, WA$/, "")} · ${g.src === "BC" ? "BC" : "WA"} ${g.id}` })) : []), [data]);
  const pickGauge = useCallback((g: Gauge | null) => {
    setSelected(g);
    if (g) { setZoomCmd((z) => ({ n: z.n + 1, kind: "to", at: [g.lon, g.lat] })); setQuery(""); }
  }, []);
  const finder = data && (
    <label className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
      Find a gauge
      <input type="search" list="d27-gauges" placeholder="river, place or id" value={query}
        className="w-[210px] rounded-sm border bg-background px-1.5 py-1 text-xs text-foreground"
        onChange={(e) => {
          setQuery(e.target.value);
          const hit = entries.find((x) => x.label === e.target.value);   // chosen from the list
          if (hit) pickGauge(hit.g);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !query.trim()) return;
          const q = query.trim().toLowerCase();
          const hit = entries.find((x) => x.label.toLowerCase().startsWith(q)) ?? entries.find((x) => x.label.toLowerCase().includes(q));
          if (hit) pickGauge(hit.g);
        }} />
      <datalist id="d27-gauges">{entries.map((x) => <option key={key(x.g)} value={x.label} />)}</datalist>
    </label>
  );

  const toolbar = data && (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Radio label="Base map" value={baseKey} onChange={setBaseKey} options={BASES.map((b) => ({ key: b.key, label: b.label, title: b.blurb }))} />
      <Radio label="Gauges" value={mode} onChange={setMode} options={[
        { key: "rise", label: "Rising", title: "Flow over the median of the 7 days before" },
        { key: "normal", label: "Against normal", title: "Percentile of 1991–2020 flows for the same week" },
      ]} />
      <Radio label="River widths" value={flowMode} onChange={setFlowMode} options={[
        { key: "today", label: "Flow that day", title: "Reaches near a gauge follow its flow" },
        { key: "mean", label: "Mean flow", title: "Mean annual flow (HydroRIVERS)" },
      ]} />
      <div className="flex min-w-[220px] flex-1 items-center gap-2">
        <Button variant="outline" size="icon" aria-label={playing ? "Pause" : "Play the event"} onClick={() => setPlaying((p) => !p)}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <Slider className="min-w-[120px] flex-1" min={0} max={data.days - 1} step={1} value={[day]}
          onValueChange={(v) => pickDay(Array.isArray(v) ? v[0] : v)} aria-label="Day, November 1 to December 7, 2021" />
      </div>
      <div className="flex gap-1">
        <Button variant="outline" size="icon" aria-label="Zoom in" onClick={() => zoom("in")}><Plus /></Button>
        <Button variant="outline" size="icon" aria-label="Zoom out" onClick={() => zoom("out")}><Minus /></Button>
        <Button variant="outline" size="icon" aria-label="Reset view" onClick={() => zoom("reset")}><RotateCcw /></Button>
        <Button variant="ghost" size="icon" aria-label={theme === "dark" ? "Light map" : "Dark map"} onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}>
          {theme === "dark" ? <Sun /> : <Moon />}
        </Button>
        <Button variant="ghost" size="icon" aria-label={full ? "Leave full screen" : "Full screen dashboard"} onClick={toggleFull}>
          {full ? <Minimize /> : <Maximize />}
        </Button>
      </div>
      {finder}
    </div>
  );

  const map = data && base && (
    <ResponsiveHydroMap base={base} gauges={data.gauges} start={data.start} day={day} mode={mode} flowMode={flowMode}
      baseKey={baseKey} theme={theme} full={full} selected={selected ? key(selected) : null} onSelect={onSelect} onHover={onHover}
      onView={setView} zoomCmd={zoomCmd} initialAt={initialAt} basin={basinShown} onBasin={onBasin} />
  );
  const strips = (compact: boolean) => data && (
    <ResponsiveStrips start={data.start} day={day} onDay={pickDay} inks={inks} rises={rises} normal={normal} compact={compact} />
  );

  if (error) return <p className="mx-auto max-w-[700px] p-5 text-red-700">Could not load the map: {error}</p>;

  // One element tree for both layouts, so switching keeps the map (and the browser's full-screen element).
  // Full screen is the event dashboard: the map fills the screen and the EDA rides over it.
  const basinInfo = base && basinShown !== null ? base.basinInfo.basins[String(basinShown)] : undefined;
  const cardEl = data && base && (card
    ? <GaugeCard g={card} day={day} start={data.start} inks={inks} onClose={selected ? () => setSelected(null) : undefined} />
    : basinInfo && basinShown !== null
      ? <BasinCard id={basinShown} b={basinInfo} grp={base.basinInfo.groups[String(basinInfo.p)]} inks={inks}
          onClose={basinPick !== null ? () => setBasinPick(null) : undefined} />
      : null);
  // How to read the two strips (under them on the page; in the HUD behind the key button)
  const stripsCaption = (
    <>
      <b className="font-normal text-foreground">How to read the strips.</b> One bar per day; click or drag across them to choose a day.
      Top: gauges rising that day (flow at least 1.5 times the median of the 7 days before), stacked by size of rise:
      pale 1.5 to 3 times, mid 3 to 8, dark 8 or more. Bottom: every gauge with a normal that day, as shares by its
      percentile against 1991–2020 flows for the same week; the dark line is the median gauge&apos;s flow as a multiple of
      its normal (right axis, log scale).
    </>
  );
  return (
    <div ref={shell} className={full ? "fixed inset-0 z-50 overflow-hidden bg-background" : ""}>
      {!embedded && !full && (
        <header className="mx-auto max-w-[700px] px-5 pt-8">
          <nav className="crumb"><a href="../day-27.html">30 Day Map Challenge 2026 · Day 27</a></nav>
          <h1 className="mt-3 text-3xl leading-tight">Rivers rising</h1>
          <p className="mt-1 text-lg">Regional scale of 2021 Pacific Northwest Atmospheric River Events</p>
          <p className="mt-2 text-muted-foreground">
            433 river gauges in British Columbia and Washington, November 1 to December 7, 2021: rises against the week before,
            and flow against 1991–2020.
          </p>
        </header>
      )}
      {(!data || !base) && <p className="mx-auto max-w-[700px] p-5 font-mono text-sm text-muted-foreground">Loading the map…</p>}
      {data && base && (
        <div className={full ? "pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center p-2 md:pr-[118px] md:pl-[270px]" : "mx-auto mt-4 max-w-[1100px] px-3"}>
          <div className={full ? "pointer-events-auto max-w-[1100px] rounded-sm border bg-background/90 px-3 py-2 shadow-sm" : ""}>
            {toolbar}
          </div>
        </div>
      )}
      {data && base && (
        <div className={full ? "absolute inset-0" : "relative mx-auto mt-3 w-full max-w-[1100px] px-2"}>
          <div className={full ? "h-full w-full" : "h-[clamp(420px,72vw,760px)] min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2"}
            tabIndex={full ? -1 : 0} aria-label="Map. Left and right arrows change the day; Space plays." onKeyDown={full ? undefined : onKey}>{map}</div>
          {cardEl && (!full || hud) && (
            <div className={full ? "pointer-events-auto absolute inset-x-2 bottom-2 z-20 flex justify-center md:inset-x-auto md:right-3 md:bottom-3 md:block" : "pointer-events-auto absolute right-4 bottom-24 hidden sm:block"}>
              {cardEl}
            </div>
          )}
        </div>
      )}
      {data && base && full && (
        <div className={`pointer-events-none absolute bottom-3 left-3 z-10 max-w-[calc(100vw-24px)] flex-col items-start gap-1 ${cardEl && hud ? "hidden md:flex" : "flex"}`}>
          <button className="pointer-events-auto rounded-sm border bg-background/90 px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
            onClick={() => setHud((h) => !h)} aria-label={hud ? "Hide the charts" : "Show the charts"}>
            {hud ? <PanelBottomClose className="inline size-3.5" /> : <PanelBottomOpen className="inline size-3.5" />} {longDate(data.start, day)}
          </button>
          {hud && (
            <button className="pointer-events-auto rounded-sm border bg-background/90 px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
              aria-expanded={keyOpen} onClick={() => setKeyOpen((k) => !k)}>
              <KeyRound className="inline size-3.5" /> {keyOpen ? "Hide the key" : "Key and how to read"}
            </button>
          )}
          {hud && keyOpen && (
            <div className="pointer-events-auto max-h-[calc(100vh-330px)] w-[min(640px,calc(100vw-24px))] overflow-auto rounded-sm border bg-background/95 p-3 shadow-sm">
              <Legend meta={base.meta} baseKey={baseKey} theme={theme} inks={inks} mode={mode} flowMode={flowMode} compact />
              <p className="mt-2 font-mono text-[11px] leading-snug text-muted-foreground">{stripsCaption}</p>
            </div>
          )}
          {hud && (
            <div className="pointer-events-auto h-[190px] w-[min(640px,calc(100vw-24px))] rounded-sm border bg-background/90 p-1 shadow-sm">
              {strips(true)}
            </div>
          )}
        </div>
      )}
      {data && base && !full && (
        <>
          {cardEl && <div className="mx-auto mt-3 px-3 sm:hidden">{cardEl}</div>}
          <p className="mx-auto mt-2 max-w-[1100px] px-4 font-mono text-[11px] text-muted-foreground">
            Drag to pan; Ctrl or ⌘ + scroll, two fingers or the buttons to zoom. Point at a gauge for its record; click to keep it.
            On the watersheds map, point at a sub-basin for its name and size. Smaller creeks appear from 3× zoom. Full screen takes every gesture.
          </p>
          <div className="mx-auto mt-5 h-[300px] w-full max-w-[820px] min-w-0 px-2">{strips(false)}</div>
          <p className="mx-auto mt-1 max-w-[820px] px-4 font-mono text-[11px] leading-snug text-muted-foreground">{stripsCaption}</p>
          <div className="mx-auto mt-6 max-w-[900px] px-5 pb-10">
            <Legend meta={base.meta} baseKey={baseKey} theme={theme} inks={inks} mode={mode} flowMode={flowMode} />
            <p className="mt-4 font-mono text-[11px] text-muted-foreground">
              <a href={`${import.meta.env.BASE_URL}data/gauges.json`} download>Gauge data (JSON)</a> ·{" "}
              {embedded ? "Methods are on the day page." : <a href="../day-27.html#methods">Methods, checks and sources</a>}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
