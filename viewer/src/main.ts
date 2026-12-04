import './style.css';
import { GlassScene } from './scene';
import {
  actorColor, buildSpans, eventTime, History, kindColors, matching, PendingRequests, positionAt, sceneNodes, targetIdentity, targetName,
} from './model';
import type { Batch, Event, MapNode, Run, Span } from './model';
import { durationLabel, evidenceDescription, eventRow, groupRecords, html, icon, kindLabels, levels, operation, outcomeName, timeLabel } from './ui';
import { layout } from './ui';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
byId('app').innerHTML = layout();
const params = new URLSearchParams(location.search);
const levelParam = Number(params.get('zoom'));
let zoom = levelParam >= 1 && levelParam <= 4 && Number.isInteger(levelParam) ? levelParam : 1;
if (params.get('embedded') === '1') document.body.dataset.embedded = '';
const scene = new GlassScene(byId('surface'), byId('scene-labels'), byId('external-label'), selectNode, (event) => {
  pickEvent(event, true);
  if (zoom < 3) setZoom(3);
});

const runSelect = byId<HTMLSelectElement>('run');
const actorSelect = byId<HTMLSelectElement>('actor');
const coverage = byId<HTMLDialogElement>('coverage');
const filterToggle = byId<HTMLButtonElement>('toggle-filters');
filterToggle.addEventListener('click', () => {
  const filters = byId('stream-filters');
  filters.hidden = !filters.hidden;
  filterToggle.setAttribute('aria-expanded', String(!filters.hidden));
});
const stream = byId('stream');
const detail = byId('detail');
const scrub = byId<HTMLInputElement>('scrub');
let runs: Run[] = [];
let run: Run | undefined;
let history = new History();
let selected: Event | undefined;
let pinned = false;
let live = true;
let playing = false;
let cursor = 0;
let queuedEvent = params.get('event') ?? '';
let queuedTime = Date.parse(params.get('at') ?? '') || 0;
let wantedRun = params.get('run') || '';
let filterQuery = '';
let filterKind = '';
let filterActor = '';
let filterOutcome = '';
let streamLimit = 60;
let openedGroup = '';
let streamRecords: Event[] = [];
let detailRecords: Event[] = [];
let lastRunPoll = 0;
let loading = true;
let gapMessage = '';
let generationChanged = false;
let connectionState = 'connecting';
let lastSelection = '';
let deniedStage = false;
let waitingCache = new Set<string>();
let mounts = new Map<string, Event>();
let actorNames = new Map<string, string>();
let networkOpen = new PendingRequests();
let mountsDirty = false;
let lastStageEvent = '';
let replayAnchor = 0;
let replayCursor = 0;
let replayFrame = 0;
let replayIndex = 0;
let replayRecords: Event[] = [];
let optionsSignature = '';
let toastTimer = 0;
let verificationTimer = 0;

function status(connection: string, label: string) {
  if (connectionState === connection && byId('connection').textContent === label) return;
  connectionState = connection;
  byId('connection').dataset.state = connection;
  byId('connection').innerHTML = `<span></span>${html(label)}`;
}

function resetHistory(retainPin: boolean) {
  const prior = retainPin && pinned ? selected : undefined;
  history = new History();
  selected = prior;
  pinned = !!prior;
  live = !prior;
  loading = true;
  if (!prior) cursor = 0;
  actorNames = new Map();
  mounts = new Map();
  waitingCache = new Set();
  networkOpen = new PendingRequests();
  mountsDirty = false;
  filterActor = '';
  actorSelect.innerHTML = '<option value="">All actors</option>';
  streamLimit = 60;
  openedGroup = '';
  gapMessage = '';
  lastStageEvent = '';
  generationChanged = retainPin;
  stopReplay();
  scene.stop();
  scene.resetPositions();
}

function setRun(next?: Run) {
  const sameId = next?.id === run?.id;
  const sameStart = next?.startedAt === run?.startedAt;
  run = next;
  if (sameId && sameStart) {
    if (coverage.open) renderCoverage();
    return;
  }
  resetHistory(sameId && !!run);
  renderEverything();
}

function runOptions() {
  const previous = runSelect.value;
  const desired = run?.id || wantedRun;
  const signature = JSON.stringify(runs.map(({ id, name, mode }) => [id, name, mode]));
  if (optionsSignature !== signature) {
    optionsSignature = signature;
    runSelect.innerHTML = runs.length
    ? runs.map((entry) => `<option value="${html(entry.id)}">${html(entry.name || entry.id)}${entry.mode === 'fixture' ? ' · fixture' : entry.mode === 'replay' ? ' · recording' : ''}</option>`).join('')
    : '<option value="">No runs</option>';
  }
  if (desired) runSelect.value = desired;
  else if (previous) runSelect.value = previous;
  runSelect.disabled = !runs.length;
}

function timeline() { return history.ordered(); }

function focusedEvent() {
  if (loading) return undefined;
  if (pinned) return selected;
  if (live) return timeline().at(-1);
  return selected ?? timeline()[positionAt(timeline(), cursor) - 1];
}

function focusedTime() {
  const event = focusedEvent();
  const value = !live || pinned ? cursor : event ? eventTime(event) : Date.parse(run?.startedAt || '');
  return Number.isFinite(value) ? value : 0;
}

function canonicalEvent() {
  return pinned || !live ? focusedEvent() : undefined;
}

function writeUrl() {
  if (!run || loading) return;
  const url = new URL(location.href);
  url.searchParams.set('run', run.id);
  url.searchParams.set('zoom', String(zoom));
  const event = canonicalEvent();
  if (event) url.searchParams.set('event', event.id);
  else url.searchParams.delete('event');
  if (event || !live) {
    const time = focusedTime();
    if (time) url.searchParams.set('at', event && eventTime(event) === time ? event.ts : new Date(time).toISOString());
  } else url.searchParams.delete('at');
  if (url.href !== location.href) window.history.replaceState(null, '', url);
  if (window.parent !== window && lastSelection !== location.href) {
    lastSelection = location.href;
    window.parent.postMessage({ type: 'glassbox:selection', url: location.href }, '*');
  }
}

function toast(message: string) {
  const target = byId('toast');
  window.clearTimeout(toastTimer);
  target.textContent = message;
  target.hidden = false;
  toastTimer = window.setTimeout(() => { target.hidden = true; }, 3400);
}

async function restoreCursor() {
  if (!queuedEvent && !queuedTime) return;
  const restoredHistory = history;
  const restoredRun = run;
  const pendingId = queuedEvent;
  let restored = pendingId ? history.get(pendingId) : undefined;
  if (!restored && pendingId && restoredRun) {
    try { restored = await api<Event>(`/api/event?run=${encodeURIComponent(restoredRun.id)}&id=${encodeURIComponent(pendingId)}`); }
    catch { /* The server may have evicted the linked record. */ }
  }
  if (restoredHistory !== history) return;
  selected = restored;
  if (!selected && queuedTime) {
    const all = timeline();
    const index = positionAt(all, queuedTime);
    selected = all[Math.max(0, index - 1)];
  }
  if (queuedEvent && selected?.id !== queuedEvent) toast('The linked event is outside the retained history.');
  cursor = queuedTime || (selected ? eventTime(selected) : 0);
  pinned = !!selected;
  live = false;
  queuedEvent = '';
  queuedTime = 0;
}

function renderIntro() {
  byId('run-title').textContent = run?.name || run?.id || 'Sandbox activity';
  const sandbox = run?.sandboxId ?? '';
  const compactSandbox = sandbox.replace(/^docker:([a-f0-9]{12})[a-f0-9]+$/i, 'Docker / $1');
  byId('run-subtitle').textContent = run ? compactSandbox || run.id : 'Waiting for a run to inspect';
  byId('run-subtitle').title = run ? [run.sandboxId, run.id].filter(Boolean).join(' · ') : '';
  const mode = byId('run-mode');
  mode.hidden = !run || !run.mode || run.mode === 'live';
  mode.textContent = run?.mode === 'fixture' ? 'Fixture' : 'Recording';
  const actorCount = byId('actor-count');
  actorCount.hidden = !run;
  actorCount.textContent = `${actorNames.size.toLocaleString()} ${actorNames.size === 1 ? 'actor' : 'actors'}`;
}

function setControl(control: HTMLElement, label: string, image: string) {
  if (control.getAttribute('aria-label') === label) return;
  control.setAttribute('aria-label', label);
  control.title = label;
  control.innerHTML = icon(image);
}

function renderControls() {
  const all = timeline();
  const first = all[0] ? eventTime(all[0]) : 0;
  const last = all.at(-1);
  const end = last ? eventTime(last) : first;
  scrub.disabled = all.length < 2;
  scrub.min = '0';
  scrub.max = String(Math.max(1, end - first));
  scrub.value = String(Math.max(0, Math.min(end - first, live && !pinned ? end - first : cursor - first)));
  byId('clock').textContent = timeLabel(live && !pinned ? end : cursor);
  const play = byId<HTMLButtonElement>('play');
  setControl(play, playing || live && !pinned ? 'Pause playback' : 'Play replay', playing || live && !pinned ? 'pause' : 'play');
  byId('live').classList.toggle('is-live', live && !pinned);
  byId('live').setAttribute('aria-pressed', String(live && !pinned));
  const offlineRun = run?.mode === 'fixture' || run?.mode === 'replay' || !!run?.endedAt;
  byId('live').querySelector('span')!.textContent = offlineRun ? 'Latest' : 'Live';
  const event = focusedEvent();
  const pin = byId<HTMLButtonElement>('pin');
  setControl(pin, pinned ? 'Unpin selected event' : 'Pin selected event', pinned ? 'unpin' : 'pin');
  pin.classList.toggle('is-selected', pinned);
  pin.setAttribute('aria-pressed', String(pinned));
  pin.disabled = !event;
  play.disabled = !all.length;
  for (const id of ['prev', 'next', 'restart', 'live']) byId<HTMLButtonElement>(id).disabled = !all.length;
  document.body.dataset.level = String(zoom);
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) button.setAttribute('aria-pressed', String(Number(button.dataset.zoom) === zoom));
  byId<HTMLButtonElement>('zoom-out').disabled = zoom <= 1;
  byId<HTMLButtonElement>('zoom-in').disabled = zoom >= levels.length;
}

function renderStream() {
  const arrivals = history.arrivals();
  const filterCount = [filterKind, filterActor, filterOutcome].filter(Boolean).length;
  filterToggle.classList.toggle('has-filters', filterCount > 0);
  const filterLabel = filterCount ? `Filters (${filterCount})` : 'Filters';
  const label = filterToggle.querySelector('span')!;
  if (label.textContent !== filterLabel) label.textContent = filterLabel;
  const records = arrivals.filter((event) => matching(event, filterQuery, filterKind, filterActor, filterOutcome));
  const current = focusedEvent();
  const groups = groupRecords(records, current);
  streamRecords = [];
  const previousFocus = stream.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.record : '';
  const previousOffset = stream.scrollTop;
  const selectedId = current?.id;
  const row = (event: Event, repeat = 0, small = false) => {
    const fragment = eventRow(event, current, streamRecords.push(event) - 1, repeat, small);
    return fragment.replace('data-event-index=', `data-record="${html(event.id)}" data-event-index=`);
  };
  stream.innerHTML = records.length
    ? groups.slice(0, streamLimit).map((group) => {
      const grouped = group.members.length > 1;
      const active = group.members.some((member) => member.id === selectedId);
      const expanded = grouped && (openedGroup === group.event.id || active);
      return row(group.event, grouped ? group.members.length : 0)
        + (expanded ? `<div class="event-members">${group.members.slice().reverse().map((event) => row(event, 0, true)).join('')}</div>` : '');
    }).join('')
    : `<div class="empty-history">${icon(loading && run ? 'wait' : 'scan', 26)}<strong>${run && loading ? 'Loading events' : arrivals.length ? 'No matching events' : 'Waiting for events'}</strong><span>${arrivals.length ? 'Try a different search or filter.' : 'Recorded activity will appear here.'}</span></div>`;
  stream.scrollTop = previousOffset;
  if (previousFocus) {
    const replacement = Array.from(stream.querySelectorAll<HTMLButtonElement>('button[data-record]')).find((element) => element.dataset.record === previousFocus);
    replacement?.focus({ preventScroll: true });
  }
  byId('stream-count').textContent = `${records.length.toLocaleString()}${records.length !== arrivals.length ? ` of ${arrivals.length.toLocaleString()}` : ''} ${arrivals.length === 1 ? 'event' : 'events'}`;
  byId('older').hidden = groups.length <= streamLimit;
}

function renderStage() {
  const all = timeline();
  const current = focusedEvent();
  const position = live && !pinned ? all.length : positionAt(all, focusedTime());
  const visible = all.slice(Math.max(0, position - 100), position).reverse();
  const displayMounts = [...mounts.values()].filter((event) => position > 0 && eventTime(event) <= eventTime(all[position - 1]));
  const nodes = sceneNodes([...displayMounts, ...visible], current);
  const localPending = live && !pinned
    ? waitingCache
    : new Set(buildSpans(all.slice(Math.max(0, position - 3000), position)).filter((span) => span.start.kind === 'network' && !span.end)
      .map((span) => span.start.actor.id));
  scene.set(nodes, localPending, current, zoom);
  const stage = byId('stage-state');
  const label = byId('state-line');
  const recent = live && !pinned && current?.receivedAt ? Date.now() - Date.parse(current.receivedAt) < 1600 : !!current;
  const waiting = localPending.size > 0 && current?.outcome !== 'denied';
  const statusText = current?.outcome === 'denied' ? 'Blocked' : waiting ? 'Waiting' : current?.outcome === 'error' ? 'Error'
    : current?.outcome === 'ok' ? 'Complete' : recent ? 'Working' : 'Idle';
  const stageClass = current?.outcome === 'denied' || current?.outcome === 'error' ? 'blocked' : waiting ? 'waiting'
    : statusText === 'Idle' ? 'idle' : 'active';
  deniedStage = stageClass === 'blocked';
  stage.className = `status-badge ${stageClass}`;
  stage.innerHTML = `<i></i><span>${statusText}</span>`;
  label.className = `state-line ${stageClass}`;
  if (current) {
    const descriptions = evidenceDescription(current);
    const glyph = descriptions.category === 'failure' ? 'info' : descriptions.category;
    const open = [...networkOpen.values()].find((event) => event.actor.id === current.actor.id) ?? networkOpen.values().next().value;
    const title = waiting && live && !pinned && open ? 'Waiting for response' : descriptions.title;
    const subtitle = waiting && live && !pinned && open ? [targetName(open), open.actor.name].filter(Boolean).join(' · ') : descriptions.tail;
    label.innerHTML = `<span class="state-icon" style="--state-color:${kindColors[current.kind] ?? '#8ca6bd'}">${icon(glyph, 18)}</span><div><strong>${html(title)}</strong><span>${html(subtitle)}</span></div>`;
  } else {
    label.innerHTML = `<span class="state-icon">${icon('wait', 18)}</span><div><strong>Waiting for activity</strong><span>Captured activity appears here as it happens.</span></div>`;
  }
  byId('scene').classList.toggle('is-blocked', deniedStage);
  lastStageEvent = current?.id ?? '';
  mountsDirty = false;
}

function renderDetail() {
  detailRecords = [];
  const event = focusedEvent();
  const all = timeline();
  detail.hidden = zoom < 2;
  if (detail.hidden) return;
  if (!event) {
    detail.innerHTML = `<div class="card-head"><div class="card-title">${icon(zoom === 4 ? 'file' : 'network', 17)}<h2>${levels[zoom - 1]}</h2></div></div><div class="no-detail">Captured events will appear here.</div>`;
    return;
  }
  const evidence = zoom === 4;
  const causal = zoom === 3;
  const position = positionAt(all, eventTime(event));
  const visible = all.slice(Math.max(0, position - 3000), Math.min(all.length, position + 130));
  const spanRecords = causal || evidence ? buildSpans(visible) : [];
  const selectedSpan = spanRecords.find((span) => span.start.id === event.id || span.end?.id === event.id);
  const label = evidence ? 'Evidence' : causal ? 'Causality' : 'Activity';
  const head = `<div class="card-head"><div class="card-title">${icon(evidence ? 'file' : causal ? 'network' : 'layers', 17)}<h2>${label}</h2></div>
    <button type="button" class="text-button copy-link" data-action="copy">${icon('link', 14)}<span>Copy link</span></button></div>`;
  const row = (record: Event) => eventRow(record, event, detailRecords.push(record) - 1);
  const summary = `<div class="detail-summary"><span class="event-glyph" style="--event-color:${kindColors[event.kind]}">${icon(event.kind, 18)}</span><div><h3>${html(operation(event))}</h3><p>${html(targetName(event) || event.actor.name)}</p></div>
    ${outcomeName(event) ? `<span class="event-outcome ${html(event.outcome ?? 'start')}">${outcomeName(event)}</span>` : ''}</div>`;
  if (evidence) {
    const fields: [string, string | number | undefined][] = [
      ['Recorded at', event.ts], ['Received at', event.receivedAt], ['Source', event.source],
      ['Actor', `${event.actor.name} · ${event.actor.kind}`], ['Process ID', event.actor.pid], ['Actor ID', event.actor.id],
      ['Parent actor', event.actor.parentId], ['Run ID', event.runId], ['Sandbox ID', event.sandboxId], ['Event ID', event.id], ['Sequence', event.seq], ['Phase', event.phase],
      ['Outcome', event.outcome], ['Correlation', event.correlationId], ['Parent event', event.parentId],
      ['Target type', event.target?.kind], ['Host', event.target?.host], ['Port', event.target?.port],
      ['Duration', selectedSpan?.end && selectedSpan.start.id !== selectedSpan.end.id ? durationLabel(Math.max(0, eventTime(selectedSpan.end) - eventTime(selectedSpan.start))) : undefined],
      ['Relationship', event.inferred ? 'Inferred by source' : undefined],
    ];
    const visibleFields = fields.filter(([, value]) => value !== undefined && value !== '');
    const sourceLink = event.target?.path && event.target.line && /^\/[^\x00-\x20]/.test(event.target.path)
      ? `<a class="file-link" data-where="file" href="vscode://file${event.target.path.split('/').map(encodeURIComponent).join('/')}:${Number(event.target.line)}">${icon('external', 13)}<span>${html(event.target.path)}:${Number(event.target.line)}</span></a>`
      : '';
    const custom = Object.entries(event.evidence ?? {});
    detail.innerHTML = head + summary + `
      <dl class="properties">${visibleFields.map(([key, value]) => `<div><dt>${html(key)}</dt><dd>${html(value)}</dd></div>`).join('')}
      ${custom.map(([key, value]) => `<div><dt>${html(key)}</dt><dd>${html(value)}</dd></div>`).join('')}</dl>
      ${sourceLink}<details class="raw"><summary>Raw event</summary><pre>${html(JSON.stringify(event, null, 2))}</pre></details>`;
    return;
  }
  if (causal) {
    const pending = spanRecords.filter((span) => span.start.kind === 'network' && span.start.actor.id === event.actor.id
      && eventTime(span.start) <= focusedTime() && (!span.end || eventTime(span.end) > focusedTime()));
    const related = visible.filter((relatedEvent) => relatedEvent.id !== event.id && (
      relatedEvent.id === event.parentId || relatedEvent.parentId === event.id || event.correlationId && relatedEvent.correlationId === event.correlationId
      || relatedEvent.actor.parentId === event.actor.id));
    const waiting = pending.length > 0 ? `<div class="causal-wait" style="--event-color:${kindColors.network}">${icon('wait', 16)}
      <span>Waiting for ${html(targetName(pending[0].start) || operation(pending[0].start))}${pending.length > 1 ? ` and ${pending.length - 1} more` : ''}</span></div>`
      : selectedSpan?.end && selectedSpan.start.id !== selectedSpan.end.id
        ? `<div class="causal-wait">${icon('wait', 16)}<span>${durationLabel(Math.max(0, eventTime(selectedSpan.end) - eventTime(selectedSpan.start)))} elapsed</span></div>` : '';
    detail.innerHTML = head + summary + waiting + renderTimeline(spanRecords, event) + (related.length ? `<h3 class="related-head">Related events</h3><div class="detail-rows">${related.slice(0, 12).map(row).join('')}</div>` : '');
    return;
  }
  const actors = new Map<string, Event>();
  const targets = new Map<string, Event>();
  for (const entry of all.slice(Math.max(0, position - 130), position).reverse()) {
    actors.set(entry.actor.id, actors.get(entry.actor.id) ?? entry);
    const target = targetIdentity(entry);
    if (target) targets.set(target, targets.get(target) ?? entry);
  }
  const jump = (entry: Event, label: string, color: string, mark: string) => `<button type="button" class="activity-object" style="--event-color:${color}" data-event-index="${detailRecords.push(entry) - 1}">${icon(mark, 15)}<span>${html(label)}</span></button>`;
  detail.innerHTML = head + summary + `<div class="activity-index"><div><h3>Actors</h3>${[...actors.values()].slice(0, 10).map((entry) => jump(entry, entry.actor.name, actorColor(entry.actor.id), 'process')).join('')}</div>
    <div><h3>Resources</h3>${[...targets.values()].slice(0, 12).map((entry) => jump(entry, targetName(entry), kindColors[entry.kind], entry.kind)).join('')}</div></div>`;
}

function renderTimeline(spans: Span[], selectedEvent: Event) {
  if (!spans.length) return '';
  const center = eventTime(selectedEvent);
  const earliest = center - 5000;
  const latest = center + 3000;
  const windowed = spans.filter(({ start, end }) => eventTime(start) <= latest && (end ? eventTime(end) >= earliest : true));
  const amount = (value: number) => Math.min(100, Math.max(0, (value - earliest) / (latest - earliest) * 100));
  const show = new Set<number>();
  const rows = windowed.slice(-75).map(({ start, end, lane }) => {
    show.add(lane);
    const current = start.id === selectedEvent.id || end?.id === selectedEvent.id;
    const left = amount(eventTime(start));
    const event = current && end?.id === selectedEvent.id ? end : start;
    const width = Math.max(1.1, amount(end ? eventTime(end) : latest) - left);
    return { lane, bar: `<button type="button" class="timeline-bar ${!end ? 'open-span' : ''} ${current ? 'selected-span' : ''}" data-event-index="${detailRecords.push(event) - 1}"
      style="left:${left}%;width:${width}%;--event-color:${kindColors[start.kind]}" title="${html(operation(start))} · ${html(start.actor.name)}"
      aria-label="${html(operation(start))} · ${html(start.actor.name)}"></button>` };
  });
  const formatted = [...show].sort((a, b) => a - b).slice(0, 16).map((lane) => `<div class="timeline-lane">${rows.filter((row) => row.lane === lane).map(({ bar }) => bar).join('')}</div>`).join('');
  return `<div class="timeline"><div class="timeline-top"><span>Parallel work</span><span>${timeLabel(earliest)} – ${timeLabel(latest)}</span></div>
    <div class="timeline-tracks">${formatted}<i style="left:${amount(center)}%"></i></div></div>`;
}

function renderCoverage() {
  const content = byId('coverage-body');
  if (!run) {
    content.innerHTML = '<div class="no-detail">Choose a run to inspect its coverage.</div>';
    return;
  }
  const sources = run.sources ?? [];
  const dropped = Math.max(run.dropped ?? 0, history.dropped);
  const gaps = history.arrivals().filter((event) => event.kind === 'capture' && event.evidence?.sourceStatus === 'gap').slice(-8).reverse();
  content.innerHTML = `<div class="coverage-summary"><strong>${html(run.name)}</strong><span>Capture started <time>${html(run.startedAt)}</time></span>
    <span>${dropped.toLocaleString()} dropped or evicted · ${history.arrivals().length.toLocaleString()} in viewer</span>
    ${run.journalStatus ? `<span>Journal · ${html(run.journalStatus)}</span>` : ''}
    ${generationChanged ? '<span class="gap-notice">The recorder started a new event sequence.</span>' : ''}
    ${gapMessage ? `<span class="gap-notice">${html(gapMessage)}</span>` : ''}
    ${gaps.map((event) => `<span class="gap-notice">${timeLabel(event.ts)} · ${html(event.source)} · ${html(event.evidence?.detail || operation(event))}</span>`).join('')}</div>
    ${sources.length ? sources.map((source) => `<section class="source">
      <h3>${html(source.name)}</h3><div class="source-tags">${(source.classes ?? []).map((kind) => `<span>${html(kindLabels[kind] ?? kind)}</span>`).join('')}</div>
      <dl class="properties"><div><dt>Capture start</dt><dd>${html(source.startedAt || 'Unreported')}</dd></div>
      <div><dt>Sampling</dt><dd>${html(source.sampling || 'Unreported')}</dd></div>
      <div><dt>Status</dt><dd>${html(source.status || 'Unreported')}</dd></div>
      <div><dt>Dropped</dt><dd>${source.dropped?.toLocaleString() ?? 'Unreported'}</dd></div>
      ${source.gaps !== undefined ? `<div><dt>Gaps</dt><dd>${source.gaps.toLocaleString()}</dd></div>` : ''}</dl></section>`).join('')
      : '<div class="no-detail">This run has no reported capture sources.</div>'}`;
}

function renderEverything() {
  renderIntro();
  renderControls();
  renderStage();
  renderStream();
  renderDetail();
  if (coverage.open) renderCoverage();
}

function setZoom(next: number) {
  zoom = Math.min(levels.length, Math.max(1, next));
  renderControls();
  renderStage();
  renderDetail();
  writeUrl();
}

function selectNode(node: MapNode) {
  pickEvent(node.event, true);
  if (zoom < 3) setZoom(3);
}

function pickEvent(event: Event, lock = false, pulse = true) {
  live = false;
  if (lock) pinned = true;
  stopReplay();
  selected = event;
  cursor = eventTime(event);
  if (pulse) {
    scene.stop();
    scene.pulse([event], false);
  }
  renderControls();
  renderStage();
  renderStream();
  renderDetail();
  writeUrl();
}

function togglePin() {
  if (!pinned) {
    const event = focusedEvent();
    if (event) pickEvent(event, true, false);
  } else {
    pinned = false;
    renderEverything();
    writeUrl();
  }
}

function goLive() {
  live = true;
  pinned = false;
  cursor = 0;
  stopReplay();
  scene.stop();
  selected = undefined;
  renderEverything();
  writeUrl();
}

function stopReplay() {
  if (replayFrame) cancelAnimationFrame(replayFrame);
  replayFrame = 0;
  playing = false;
  replayRecords = [];
}

function restartReplay() {
  const first = timeline()[0];
  if (!first) return;
  live = false;
  pinned = false;
  stopReplay();
  scene.stop();
  cursor = eventTime(first) - 1;
  selected = undefined;
  renderEverything();
  writeUrl();
}

function step(direction: number) {
  const all = timeline();
  const current = focusedEvent();
  let from = current ? all.findIndex(({ id }) => id === current.id) : positionAt(all, cursor) - 1;
  if (from === -1 && direction < 0) from = 1;
  const target = all[Math.min(all.length - 1, Math.max(0, from + direction))];
  if (target) pickEvent(target);
}

function playPause() {
  if (live || playing) {
    if (live) {
      const event = focusedEvent();
      if (event) pickEvent(event, false, false);
    } else {
      stopReplay();
      renderControls();
      writeUrl();
    }
    return;
  }
  const all = timeline();
  if (!all.length) return;
  if (cursor >= eventTime(all.at(-1)!)) restartReplay();
  pinned = false;
  playing = true;
  replayAnchor = performance.now();
  replayRecords = all.slice();
  replayCursor = cursor;
  replayIndex = positionAt(all, cursor);
  replayFrame = requestAnimationFrame(runReplay);
  renderControls();
}

function runReplay(now: number) {
  if (!playing) return;
  const all = replayRecords;
  if (!all.length) return stopReplay();
  const end = eventTime(all.at(-1)!);
  cursor = Math.min(end, replayCursor + now - replayAnchor);
  const position = positionAt(all, cursor);
  if (position !== replayIndex) {
    const events = all.slice(Math.min(position, replayIndex), position);
    replayIndex = position;
    selected = all[position - 1];
    scene.pulse(events, false);
    renderEverything();
    writeUrl();
  } else {
    scrub.value = String(Math.max(0, cursor - eventTime(all[0])));
    byId('clock').textContent = timeLabel(cursor);
  }
  if (cursor < end) replayFrame = requestAnimationFrame(runReplay);
  else {
    stopReplay();
    renderControls();
    writeUrl();
  }
}

function moveCursor(value: number) {
  const all = timeline();
  if (!all.length) return;
  stopReplay();
  scene.stop();
  live = false;
  cursor = eventTime(all[0]) + value;
  selected = all[positionAt(all, cursor) - 1];
  renderEverything();
  writeUrl();
}

function copyLink() {
  const url = new URL(location.href);
  const event = focusedEvent();
  if (run) url.searchParams.set('run', run.id);
  if (event) {
    url.searchParams.set('event', event.id);
    url.searchParams.set('at', event.ts);
  }
  url.searchParams.set('zoom', String(zoom));
  url.searchParams.delete('embedded');
  if (!navigator.clipboard) {
    toast('Clipboard unavailable in this browser.');
    return;
  }
  void navigator.clipboard.writeText(url.href).then(() => toast('Link copied.'), () => toast('Clipboard permissions are unavailable.'));
}

function observeEvents(records: Event[]) {
  let actorsChanged = false;
  for (const event of records) {
    if (actorNames.size < 12000 && !actorNames.has(event.actor.id)) {
      actorNames.set(event.actor.id, event.actor.name);
      scene.observeActor(event.actor.id);
      actorsChanged = true;
    }
    if (event.kind === 'mount') {
      const id = targetIdentity(event);
      if (id && !mounts.has(id) && mounts.size < 32) {
        mounts.set(id, event);
        mountsDirty = true;
      }
    }
    networkOpen.ingest(event);
  }
  waitingCache = new Set([...networkOpen.values()].map((event) => event.actor.id));
  if (actorsChanged) {
    actorSelect.innerHTML = '<option value="">All actors</option>'
      + [...actorNames].slice(0, 1000).map(([id, name]) => `<option value="${html(id)}">${html(name)}</option>`).join('');
    actorSelect.value = filterActor;
  }
}

async function api<T>(endpoint: string): Promise<T> {
  const result = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(4800) });
  if (!result.ok) throw new Error(`Request failed (${result.status})`);
  return result.json() as Promise<T>;
}

async function readRuns() {
  runs = await api<Run[] | null>('/api/runs') ?? [];
  const selectedRun = runs.find((entry) => entry.id === (wantedRun || run?.id)) ?? runs[0];
  if (wantedRun && selectedRun && wantedRun !== selectedRun.id) {
    toast('The linked run is unavailable.');
    queuedEvent = '';
    queuedTime = 0;
    wantedRun = '';
  }
  if (selectedRun || !run) setRun(selectedRun);
  runOptions();
}

async function poll() {
  let immediate = false;
  try {
    const now = performance.now();
    if (now - lastRunPoll > (run ? 5000 : 1000) || !lastRunPoll) {
      lastRunPoll = now;
      await readRuns();
    }
    if (run) {
      let readFrom = history;
      let previous = readFrom.cursor;
      const query = new URLSearchParams({ run: run.id, after: String(previous), limit: '1000' });
      if (readFrom.generation) query.set('generation', readFrom.generation);
      const batch = await api<Batch>(`/api/events?${query}`);
      if (readFrom !== history) {
        immediate = true;
        return;
      }
      if (batch.reset || batch.generation && readFrom.generation && batch.generation !== readFrom.generation
        || batch.next < previous && batch.events?.length) {
        resetHistory(true);
        readFrom = history;
        previous = 0;
      }
      if (batch.oldest > previous + 1) gapMessage = `Sequence ${previous + 1}–${batch.oldest - 1} is outside server retention.`;
      const oldDropped = history.dropped;
      const records = (batch.events ?? []).filter(({ seq, id }) => seq > previous && !readFrom.get(id));
      readFrom.ingest(batch);
      if (pinned && selected) selected = readFrom.get(selected.id) ?? selected;
      observeEvents(records);
      const booting = loading;
      immediate = (batch.events?.length ?? 0) === 1000;
      if (booting && immediate && history.arrivals().length < history.cap) return;
      if (booting) {
        loading = false;
        await restoreCursor();
        if (readFrom !== history) return;
        renderEverything();
        if (!generationChanged && selected) scene.pulse([selected], false);
        else if (!generationChanged && live) scene.pulse(records.filter((event) => event.receivedAt && Date.now() - Date.parse(event.receivedAt) < 1200));
        writeUrl();
      } else if (records.length) {
        if (live && !pinned) {
          const current = focusedEvent();
          if (current?.id !== lastStageEvent || mountsDirty || records.some((entry) => entry.kind !== 'metric' && entry.kind !== 'capture')) renderStage();
          scene.pulse(records);
          window.clearTimeout(verificationTimer);
          verificationTimer = window.setTimeout(() => { if (live && !pinned && byId('stage-state').textContent === 'Working') renderStage(); }, 1630);
        }
        renderIntro();
        renderControls();
        renderStream();
        if (live && !pinned) renderDetail();
      } else if (oldDropped !== history.dropped && coverage.open) renderCoverage();
      status('connected', 'Connected');
    } else {
      loading = false;
      renderStream();
      status('connected', 'Connected');
    }
  } catch {
    status('disconnected', 'Reconnecting');
    lastRunPoll = 0;
  } finally {
    window.setTimeout(poll, immediate ? 0 : connectionState === 'disconnected' ? 750 : document.hidden ? 1300 : run ? 90 : 450);
  }
}

runSelect.addEventListener('change', () => {
  wantedRun = runSelect.value;
  queuedEvent = '';
  queuedTime = 0;
  setRun(runs.find((entry) => entry.id === wantedRun));
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) button.addEventListener('click', () => setZoom(Number(button.dataset.zoom)));
byId('zoom-out').onclick = () => setZoom(zoom - 1);
byId('zoom-in').onclick = () => setZoom(zoom + 1);
byId('next').onclick = () => step(1);
byId('prev').onclick = () => step(-1);
byId('restart').onclick = restartReplay;
byId('play').onclick = playPause;
byId('pin').onclick = togglePin;
byId('live').onclick = goLive;
byId('older').onclick = () => { streamLimit += 70; renderStream(); };
byId('coverage-btn').onclick = () => {
  renderCoverage();
  coverage.showModal();
  byId('coverage-btn').setAttribute('aria-expanded', 'true');
};
coverage.addEventListener('close', () => { byId('coverage-btn').setAttribute('aria-expanded', 'false'); });
byId('close-coverage').onclick = () => coverage.close();
coverage.addEventListener('click', (event) => { if (event.target === coverage) coverage.close(); });
scrub.addEventListener('input', () => moveCursor(Number(scrub.value)));
byId<HTMLInputElement>('query').addEventListener('input', (event) => {
  filterQuery = (event.target as HTMLInputElement).value.trim();
  streamLimit = 60;
  renderStream();
});
for (const [id, set] of [
  ['kind', (value: string) => { filterKind = value; }],
  ['actor', (value: string) => { filterActor = value; }],
  ['outcome', (value: string) => { filterOutcome = value; }],
] as const) {
  byId<HTMLSelectElement>(id).addEventListener('change', (event) => {
    set((event.target as HTMLSelectElement).value);
    streamLimit = 60;
    renderStream();
  });
}
stream.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-event-index]');
  const row = button && streamRecords[Number(button.dataset.eventIndex)];
  if (!button || !row) return;
  if (button.querySelector('.repeat-count')) {
    openedGroup = openedGroup === row.id ? '' : row.id;
    renderStream();
  } else {
    pickEvent(row, true);
    if (zoom === 4) detail.scrollIntoView({ block: 'nearest' });
  }
});
detail.addEventListener('click', (event) => {
  const element = (event.target as HTMLElement).closest<HTMLElement>('[data-event-index], [data-action], [data-where]');
  if (!element) return;
  const focus = focusedEvent();
  if (element.dataset.where === 'file' && focus?.target?.path && focus.target.line && window.parent !== window) {
    event.preventDefault();
    window.parent.postMessage({ type: 'glassbox:open-file', path: focus.target.path, line: focus.target.line }, '*');
  } else if (element.dataset.action === 'copy') copyLink();
  else if (element.dataset.eventIndex !== undefined) {
    const row = detailRecords[Number(element.dataset.eventIndex)];
    if (row) pickEvent(row, true);
  }
});
let wheel = 0;
let lastWheel = 0;
byId('scene').addEventListener('wheel', (event) => {
  if (event.deltaX && Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
  event.preventDefault();
  const now = performance.now();
  if (now - lastWheel > 350) wheel = 0;
  wheel += event.deltaY;
  if (Math.abs(wheel) < 38 || now - lastWheel < 180) return;
  setZoom(zoom + (wheel > 0 ? -1 : 1));
  lastWheel = now;
  wheel = 0;
}, { passive: false });
let pinch = 0;
const pinchSize = (event: TouchEvent) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY);
byId('scene').addEventListener('touchstart', (event) => { pinch = event.touches.length === 2 ? pinchSize(event) : 0; }, { passive: true });
byId('scene').addEventListener('touchmove', (event) => {
  if (!pinch || event.touches.length !== 2) return;
  event.preventDefault();
  const size = pinchSize(event);
  if (Math.abs(size - pinch) < 42) return;
  setZoom(zoom + (size > pinch ? 1 : -1));
  pinch = size;
}, { passive: false });
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented || coverage.open) return;
  if ((event.target as HTMLElement)?.closest('input,select,textarea,[contenteditable]')) return;
  const key = event.key;
  if (/^[1-4]$/.test(key)) setZoom(Number(key));
  else if (key === '[' || key === '-') setZoom(zoom - 1);
  else if (key === ']' || key === '+') setZoom(zoom + 1);
  else if (key === 'ArrowRight' || key === 'ArrowDown') step(1);
  else if (key === 'ArrowLeft' || key === 'ArrowUp') step(-1);
  else if (key === ' ' && !(event.target as HTMLElement)?.closest('button,a')) playPause();
  else if (key.toLowerCase() === 'p') togglePin();
  else if (key === 'Home') restartReplay();
  else if (key === 'End' || key.toLowerCase() === 'l') goLive();
  else if (key === '/') byId('query').focus();
  else return;
  event.preventDefault();
});

renderEverything();
if (window.parent !== window) window.parent.postMessage({ type: 'glassbox:ready' }, '*');
void poll();
