import { eventTime, eventTitle, kindColors, kinds, targetName } from './model';
import type { Event, EventKind } from './model';

const iconPaths: Record<string, string> = {
  logo: '<path d="M12 2.75 21 7.9v8.2l-9 5.15-9-5.15V7.9l9-5.15Z"/><path d="m3 7.9 9 5.1 9-5.1M12 13v8.25M7.5 5.3l9 5.15v3.9"/><circle cx="16.5" cy="16.8" r=".8" fill="currentColor" stroke="none"/>',
  layers: '<path d="m12 4 9 5-9 5-9-5 9-5Zm-8 9 8 4.5 8-4.5m-16 4 8 4.5 8-4.5"/>',
  shield: '<path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  replay: '<path d="M4 10a8 8 0 1 1 1.7 7.3M4 4v6h6"/>',
  prev: '<path d="M7 5v14m11-14-8 7 8 7z"/>',
  next: '<path d="M17 5v14M6 5l8 7-8 7z"/>',
  pause: '<path d="M9 5v14m6-14v14" stroke-width="3"/>',
  play: '<path d="m8 5 11 7-11 7z" fill="currentColor"/>',
  cursor: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/>',
  pin: '<path d="m15 3 6 6-2.6 1.4-2.2 4.4v2.7h-2.7L11 15l-6 6m2-8v-2.7h2.7l4.4-2.2L15 3Z"/>',
  unpin: '<path d="m5 5 14 14m-7-10 2-1 1-5 6 6-5 1-1 2m2 3v2h-3l-3-2-6 6m2-8v-3h3"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  minus: '<path d="M5 12h14"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  external: '<path d="M14 4h6v6m0-6-9 9m7 0v6H5V6h6"/>',
  link: '<path d="m10 13 4-4M8 16l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 0 1-1a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0"/>',
  file: '<path d="M6 3h8l4 4v14H6V3Z"/><path d="M14 3v5h4M9 12h6m-6 4h4"/>',
  process: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="m8 9 3 3-3 3m5 0h3"/>',
  network: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  policy: '<path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Z"/><path d="m9.5 9.5 5 5m0-5-5 5"/>',
  tool: '<path d="m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2Z"/>',
  mount: '<path d="M4 6h16l1 8H3l1-8Zm-1 8v5h18v-5m-14 2.5h3"/>',
  lifecycle: '<path d="M4 13h4l3-6 3 10 2-4h4"/>',
  metric: '<path d="M4 19h16M6 15v-4m4 4V8m4 7v-3m4 3V5"/>',
  capture: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.2M4 12h.2M4 18h.2" />',
  info: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5m0-8h.01"/>',
  wait: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  scan: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M8 12h8"/>',
};

export function icon(name: string, size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] ?? ''}</svg>`;
}

export const levels = ['Glance', 'Activity', 'Causality', 'Evidence'];
export function button(id: string, name: string, image: string, other = '') {
  return `<button type="button" id="${id}" class="icon-button ${other}" title="${name}" aria-label="${name}">${icon(image)}</button>`;
}

export function layout() {
  return `
  <header class="app-header">
    <div class="app-brand">${icon('logo', 29)}<span>Glassbox</span></div>
    <div class="run-switch"><select id="run" aria-label="Run" disabled><option value="">Finding runs…</option></select>${icon('chevron', 14)}</div>
    <div class="header-end"><span class="connection" id="connection" aria-live="polite"><span></span>Connecting</span><button class="text-button coverage-button" id="coverage-btn" type="button" aria-expanded="false">${icon('shield', 16)}<span>Coverage</span></button></div>
  </header>
  <main class="workspace">
    <div class="intro">
      <div><div class="context-line"><span class="context-dot"></span><span>Sandbox inspector</span><span class="intro-mode" id="run-mode" hidden></span></div>
      <h1 id="run-title">Sandbox activity</h1><p id="run-subtitle">Waiting for a run to inspect</p></div>
      <div class="intro-counts"><div><span id="actor-count">–</span><small>Actors</small></div><div><span id="event-count">–</span><small>Events</small></div></div>
    </div>
    <nav class="zoom-nav" aria-label="Inspection level">
      ${levels.map((level, index) => `<button class="zoom-option" data-zoom="${index + 1}" aria-pressed="${index === 0}" type="button"><span>${icon(['scan', 'layers', 'network', 'file'][index], 15)}</span>${level}</button>`).join('')}
    </nav>
    <div class="workspace-grid" id="workspace-grid">
      <div class="left-column">
        <section class="scene-card" aria-label="Sandbox map">
          <div class="card-head stage-head">
            <div class="card-title">${icon('layers', 17)}<h2>Sandbox map</h2></div>
            <span class="status-badge" id="stage-state"><i></i><span>Idle</span></span>
          </div>
          <div class="scene" id="scene">
            <div id="surface" class="surface" role="img" aria-label="Isometric view of the sandbox"></div>
            <div id="scene-labels" aria-label="Actors and resources"></div>
            <div id="external-label" class="outside-tag">Boundary</div>
            <div class="stage-axis" aria-hidden="true"><svg width="38" height="30" viewBox="0 0 38 30" fill="none"><path d="M18 19V7m0 12L7 24m11-5 11 5" stroke="#70869c" stroke-width="1.1" stroke-linecap="round"/><circle cx="18" cy="19" r="1.6" fill="#a4d4dc"/><circle cx="18" cy="6" r="1.5" fill="#7890a6"/><circle cx="6" cy="24.3" r="1.5" fill="#7890a6"/><circle cx="30" cy="24.3" r="1.5" fill="#7890a6"/></svg></div>
            <div class="scene-zoom">${button('zoom-out', 'Zoom out', 'minus')}${button('zoom-in', 'Zoom in', 'plus')}</div>
          </div>
          <div class="state-line" id="state-line" aria-live="polite">${icon('wait', 19)}<div><strong>Waiting for activity</strong><span>Captured activity appears here as it happens.</span></div></div>
          <div class="controls">
            <div class="transport">
              ${button('restart', 'Restart replay', 'replay')}${button('prev', 'Previous event', 'prev')}${button('play', 'Pause playback', 'pause', 'play-button')}${button('next', 'Next event', 'next')}
            </div>
            <div class="scrub"><label class="sr-only" for="scrub">Replay position</label><input id="scrub" type="range" min="0" max="1" value="0" step="1" disabled><span id="clock">—</span></div>
            <button type="button" id="live" class="live-button" aria-label="Return to live"><i></i><span>Live</span></button>
          </div>
        </section>
        <section id="detail" class="detail-panel" hidden></section>
      </div>
      <aside class="activity-card" aria-labelledby="activity-heading">
        <div class="card-head activity-head">
          <div class="card-title">${icon('list', 18)}<h2 id="activity-heading">Event stream</h2></div>
          ${button('pin', 'Pin selected event', 'pin')}
        </div>
        <div class="stream-tools">
          <div class="search">${icon('search', 17)}<input id="query" type="search" placeholder="Search events" aria-label="Search events" autocomplete="off"></div>
          <div class="filter-set">
            <label class="filter"><span class="sr-only">Event type</span><select id="kind"><option value="">All types</option>${kinds.map((kind) => `<option value="${kind}">${kindLabels[kind]}</option>`).join('')}</select>${icon('chevron', 13)}</label>
            <label class="filter"><span class="sr-only">Actor</span><select id="actor"><option value="">All actors</option></select>${icon('chevron', 13)}</label>
            <label class="filter outcome-filter"><span class="sr-only">Outcome</span><select id="outcome"><option value="">Any outcome</option><option value="ok">OK</option><option value="error">Error</option><option value="denied">Denied</option><option value="unknown">Unknown</option></select>${icon('chevron', 13)}</label>
          </div>
        </div>
        <div id="stream" class="stream" aria-label="Event history"></div>
        <div class="stream-foot"><span id="stream-count">0 events</span><button id="older" class="simple-button" type="button" hidden>Show more ${icon('chevron', 12)}</button></div>
      </aside>
    </div>
  </main>
  <dialog id="coverage" aria-labelledby="coverage-title">
    <div class="dialog-head"><div class="card-title">${icon('shield', 20)}<h2 id="coverage-title">Capture coverage</h2></div>${button('close-coverage', 'Close coverage', 'close')}</div>
    <div id="coverage-body" class="coverage-content"></div>
  </dialog>
  <div id="toast" class="toast" role="status" hidden></div>`;
}

export const kindLabels: Record<EventKind, string> = {
  lifecycle: 'Lifecycle', process: 'Process', file: 'File', network: 'Network', tool: 'Tool', policy: 'Policy',
  mount: 'Mount', metric: 'Metric', capture: 'Capture',
};

export function html(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function timeLabel(stamp: string | number | undefined) {
  if (!stamp) return '—';
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) ? timeFormat.format(date) : '—';
}

export function durationLabel(ms: number) {
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`;
}

export function shortLabel(value: string) {
  if (!value.includes('/')) return value;
  if (value.startsWith('/')) return value.split('/').filter(Boolean).at(-1) || value;
  return value;
}

export function operation(event: Event) {
  const title = eventTitle(event);
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function outcomeName(event: Event) {
  if (event.outcome === 'denied') return 'Denied';
  if (event.outcome === 'error') return 'Error';
  if (event.outcome === 'ok') return 'OK';
  if (event.phase === 'start') return 'Started';
  return event.outcome === 'unknown' ? 'Unknown' : '';
}

export function evidenceDescription(event: Event) {
  const target = targetName(event);
  const tail = [shortLabel(target), event.actor.name].filter(Boolean).join(' · ');
  let title = operation(event);
  let category: string = event.kind;
  if (event.outcome === 'denied') {
    title = 'Stopped at the wall';
    category = 'policy';
  } else if (event.outcome === 'error') {
    title = `${title} failed`;
    category = 'failure';
  } else if (event.kind === 'network' && event.phase === 'finish') title = 'Response received';
  else if (event.kind === 'network' && event.phase === 'start') title = 'Request sent';
  else if (event.kind === 'file' && /read|open|access/.test(event.operation)) title = 'Reading a file';
  else if (event.kind === 'file' && /writ|creat|sav|modif/.test(event.operation)) title = 'Writing a file';
  return { category, title, tail };
}

export type EventGroup = { event: Event; members: Event[] };

export function groupRecords(records: Event[], selected?: Event): EventGroup[] {
  const groups: EventGroup[] = [];
  let previous: EventGroup | undefined;
  for (const event of records) {
    const recent = previous?.members.at(-1);
    if (recent && event.id !== selected?.id && recent.id !== selected?.id
      && event.seq - recent.seq <= 5 && Math.abs(eventTime(event) - eventTime(recent)) < 850
      && event.kind === recent.kind && event.operation === recent.operation
      && event.phase === recent.phase && event.actor.id === recent.actor.id
      && targetName(event) === targetName(recent) && event.outcome === recent.outcome) {
      previous!.event = event;
      previous!.members.push(event);
      continue;
    }
    previous = { event, members: [event] };
    groups.push(previous);
  }
  return groups.reverse();
}

export function eventRow(event: Event, selected: Event | undefined, index: number, repeat = 0, small = false) {
  const outcome = outcomeName(event);
  const target = shortLabel(targetName(event));
  const title = operation(event);
  const kind = kindLabels[event.kind] ?? event.kind;
  return `<button type="button" class="event-row ${small ? 'member-row' : ''}" data-event-index="${index}" aria-pressed="${event.id === selected?.id}" style="--event-color:${kindColors[event.kind] ?? '#a0afc3'}">
    <span class="event-glyph">${icon(event.kind, 15)}</span><span class="event-info"><span class="event-name">${html(title)}${repeat ? `<span class="repeat-count" aria-label="${repeat} occurrences">×${repeat}</span>` : ''}</span>
    <span class="event-meta" title="${html(targetName(event))}">${html(target ? `${target} · ${event.actor.name}` : `${kind} · ${event.actor.name}`)}</span></span>
    <span class="event-tail"><time datetime="${html(event.ts)}">${timeLabel(event.ts)}</time>${outcome ? `<span class="event-outcome ${html(event.outcome ?? 'start')}">${outcome}</span>` : ''}</span>
  </button>`;
}
