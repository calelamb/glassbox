export type EventKind = 'lifecycle' | 'process' | 'file' | 'network' | 'tool' | 'policy' | 'mount' | 'metric' | 'capture';
export type Outcome = 'ok' | 'error' | 'denied' | 'unknown';
export type Actor = { id: string; name: string; kind: string; pid?: number; parentId?: string };
export type Target = { kind: string; name: string; path?: string; line?: number; host?: string; port?: number };
export type Event = {
  version: 1; id: string; seq: number; runId: string; sandboxId: string; ts: string; receivedAt?: string;
  actor: Actor; kind: EventKind; operation: string; phase: 'start' | 'finish' | 'instant'; target?: Target;
  outcome?: Outcome; source: string; correlationId?: string; parentId?: string; evidence?: Record<string, string>;
  inferred?: boolean;
};
export type Source = { name: string; classes?: EventKind[]; sampling?: string; startedAt?: string; dropped?: number; status?: string; gaps?: number };
export type Run = {
  id: string; sandboxId: string; name: string; startedAt: string; endedAt?: string; sources?: Source[];
  dropped: number; retained: number; mode?: string; journalStatus?: string;
};
export type Batch = { events: Event[] | null; next: number; oldest: number; dropped: number; generation?: string; reset?: boolean };

export const kinds: EventKind[] = ['tool', 'process', 'file', 'network', 'policy', 'mount', 'lifecycle', 'metric', 'capture'];
export const kindColors: Record<EventKind, string> = {
  tool: '#475c7d', process: '#6c6150', file: '#586957', network: '#3158a5',
  policy: '#735f52', mount: '#6a6576', lifecycle: '#636760', metric: '#606a70', capture: '#636760',
};

export class History {
  private records: Event[] = [];
  private byId = new Map<string, Event>();
  private sorted?: Event[];
  readonly cap: number;
  cursor = 0;
  dropped = 0;
  oldest = 0;
  generation = '';

  constructor(cap = 12000) { this.cap = cap; }

  ingest(batch: Batch) {
    const previous = this.cursor;
    for (const event of batch.events ?? []) {
      if (event.seq <= previous || this.byId.has(event.id)) continue;
      this.records.push(event);
      this.byId.set(event.id, event);
      this.sorted = undefined;
    }
    if (this.records.length > this.cap) {
      for (const event of this.records.splice(0, this.records.length - this.cap)) this.byId.delete(event.id);
    }
    this.cursor = Math.max(this.cursor, batch.next ?? 0, this.records.at(-1)?.seq ?? 0);
    this.dropped = batch.dropped ?? 0;
    this.oldest = batch.oldest ?? 0;
    this.generation = batch.generation || this.generation;
  }

  arrivals() { return this.records; }
  get(id: string) { return this.byId.get(id); }
  ordered() {
    return this.sorted ??= this.records.slice().sort((a, b) => eventTime(a) - eventTime(b) || a.seq - b.seq);
  }
}

export function eventTime(event: Event) {
  return Date.parse(event.ts) || 0;
}

export function positionAt(records: Event[], time: number) {
  let low = 0;
  let high = records.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (eventTime(records[mid]) <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function targetName(event: Event) {
  return event.target?.path || event.target?.name || event.target?.host || '';
}

export function targetIdentity(event: Event) {
  const target = event.target;
  return target && [target.kind, target.path || target.name, target.host, target.port].join(':');
}

export function eventTitle(event: Event) {
  return event.operation.replace(/[_.-]+/g, ' ').trim() || event.kind;
}

export function matching(event: Event, query: string, kind: string, actor: string, outcome = '') {
  if (kind && event.kind !== kind || actor && event.actor.id !== actor || outcome && event.outcome !== outcome) return false;
  if (!query) return true;
  const value = [event.id, event.actor.name, event.actor.id, eventTitle(event), event.kind, targetName(event),
    event.target?.host, event.target?.port, event.source, event.outcome, event.correlationId,
    ...Object.entries(event.evidence ?? {}).flat()].join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((part) => value.includes(part));
}

export type Span = { start: Event; end?: Event; lane: number };

export function correlationKey(event: Event) {
  return event.correlationId && [event.actor.id, event.kind, event.correlationId].join('\x00');
}

export class PendingRequests {
  private open = new Map<string, Event>();
  private finished = new Set<string>();

  ingest(event: Event) {
    if (event.kind !== 'network' || event.phase === 'instant') return;
    const key = correlationKey(event);
    if (event.phase === 'finish') {
      const previous = (event.parentId && this.open.get(event.parentId))
        || (key && [...this.open.values()].find((start) => correlationKey(start) === key));
      if (previous) this.open.delete(previous.id);
      else {
        const id = event.parentId || key;
        if (id) this.finished.add(id);
        if (this.finished.size > 1024) this.finished.delete(this.finished.values().next().value!);
      }
      return;
    }
    const closed = this.finished.delete(event.id) || (key && this.finished.delete(key));
    if (closed) return;
    if (this.open.size >= 1024) this.open.delete(this.open.keys().next().value!);
    this.open.set(event.id, event);
  }

  values() { return this.open.values(); }
}

export function buildSpans(events: Event[]): Span[] {
  const relevant = events.filter((event) => event.kind !== 'metric');
  const spans: Span[] = [];
  const starts = new Map<string, Span>();
  const correlated = new Map<string, Span[]>();
  for (const event of relevant) {
    if (event.phase !== 'start') continue;
    const span: Span = { start: event, lane: 0 };
    spans.push(span);
    starts.set(event.id, span);
    const key = correlationKey(event);
    if (key) {
      const queue = correlated.get(key) ?? [];
      queue.push(span);
      correlated.set(key, queue);
    }
  }
  for (const event of relevant) {
    if (event.phase === 'start') continue;
    if (event.phase === 'finish') {
      const parent = event.parentId ? starts.get(event.parentId) : undefined;
      if (parent && !parent.end && parent.start.kind === event.kind && parent.start.actor.id === event.actor.id) {
        parent.end = event;
        continue;
      }
      const key = correlationKey(event);
      const candidate = key ? correlated.get(key)?.find((span) => !span.end) : undefined;
      if (candidate) {
        candidate.end = event;
        continue;
      }
    }
    spans.push({ start: event, end: event, lane: 0 });
  }
  spans.sort((a, b) => eventTime(a.start) - eventTime(b.start) || a.start.seq - b.start.seq);
  const laneEnd: number[] = [];
  for (const span of spans) {
    const start = eventTime(span.start);
    const end = span.end ? Math.max(start, eventTime(span.end)) : Number.POSITIVE_INFINITY;
    const free = laneEnd.findIndex((value) => value <= start);
    span.lane = free < 0 ? laneEnd.length : free;
    laneEnd[span.lane] = end;
  }
  return spans;
}

export type Motion = 'request' | 'response' | 'denial' | 'read' | 'write' | 'local' | 'failure';

export function visualMotion(event: Event): Motion {
  if (event.outcome === 'denied') return 'denial';
  if (event.outcome === 'error') return 'failure';
  if (event.kind === 'network') return event.phase === 'finish' ? 'response' : 'request';
  if (event.kind === 'file') {
    if (/read|access|open/i.test(event.operation)) return 'read';
    if (/write|create|save|modify|rename/i.test(event.operation)) return 'write';
  }
  return 'local';
}

export type Place = 'actor' | 'file' | 'mount' | 'endpoint' | 'object';
export type Point = [x: number, y: number, z: number];
const cells: Record<Place, [number, number][]> = {
  actor: [[-1.85, 0.85], [-0.65, 1.5], [0.55, 1.65], [-2.2, 2.0], [-0.45, 0.35], [0.8, 0.45], [-1.0, 2.65]],
  file: [[0.35, -1.8], [1.5, -1.25], [0.6, -0.45], [2.3, -2.2], [-0.8, -1.35], [2.65, -0.3], [1, -2.65]],
  mount: [[3.8, 1.35], [3.8, 0.1], [3.8, -1.35], [3.8, 2.45], [3.8, -2.3]],
  endpoint: [[5.45, -1.95], [5.45, 0.25], [5.45, -0.85], [5.45, 1.55], [5.45, 2.65]],
  object: [[-2.7, -1.65], [-2.7, -0.35], [-1.55, -2.4], [-2.8, 0.4], [-1.75, -0.5]],
};

export function hash(value: string) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return result >>> 0;
}

export function stablePosition(kind: Place, id: string): Point {
  const key = hash(id);
  const [x, z] = cells[kind][key % cells[kind].length];
  const slop = ((key >>> 9) % 113 / 112 - 0.5) * 0.42;
  return [x + (kind === 'mount' ? 0 : slop), 0, z + slop];
}

export class ActorPositions {
  private positions = new Map<string, Point>();

  reserve(id: string): Point {
    const known = this.positions.get(id);
    if (known) return known;
    const initial = stablePosition('actor', id);
    if (this.positions.size >= 72) return initial;
    const free = (point: Point) => ![...this.positions.values()].some(([x, , z]) => Math.hypot(point[0] - x, point[2] - z) < .74);
    if (free(initial)) {
      this.positions.set(id, initial);
      return initial;
    }
    const angle = (hash(id) % 360) * Math.PI / 180;
    for (const distance of [.88, 1.36, 1.88, 2.45, 3.05]) {
      for (let step = 0; step < 8; step++) {
        const arc = angle + step * Math.PI / 4;
        const x = initial[0] + distance * Math.cos(arc);
        const z = initial[2] + distance * Math.sin(arc);
        const candidate: Point = [x, 0, z];
        if (x >= -3.25 && x <= 3.25 && z >= -2.4 && z <= 2.43 && free(candidate)) {
          this.positions.set(id, candidate);
          return candidate;
        }
      }
    }
    this.positions.set(id, initial);
    return initial;
  }
}

export type MapNode = {
  id: string; label: string; place: Place; point: Point; event: Event; color: string; agent?: boolean; count: number;
};
export const actorColors = ['#3158a5', '#34516c', '#586f9f', '#3c6970', '#575074', '#3a6892'];
export function actorColor(id: string) { return actorColors[hash(id) % actorColors.length]; }

export function actorNode(event: Event): MapNode {
  const { id, name, kind } = event.actor;
  return { id, label: name, place: 'actor', point: stablePosition('actor', id), event, color: actorColor(id), agent: /agent|assistant/i.test(kind), count: 1 };
}

export function resourceNode(event: Event): MapNode | undefined {
  const id = targetIdentity(event);
  if (!id || !event.target) return;
  const raw = event.target.kind;
  const place = event.kind === 'mount' || /mount|volume/i.test(raw) ? 'mount'
    : /endpoint|socket|service|host|url|network/i.test(raw) || event.kind === 'network' || event.kind === 'policy' && !!event.target.host ? 'endpoint'
      : /file|image|directory|path/i.test(raw) || event.kind === 'file' ? 'file' : 'object';
  return { id, label: event.target.path?.split('/').filter(Boolean).at(-1) || event.target.name || event.target.host || raw,
    place, point: stablePosition(place, id), event, color: kindColors[place === 'endpoint' ? 'network' : place === 'object' ? event.kind : place], count: 1 };
}

export function sceneNodes(records: Event[], selected?: Event) {
  const actors = new Map<string, MapNode>();
  const resources = new Map<string, MapNode>();
  const include = (event: Event) => {
    if (/metric|capture/.test(event.kind)) return;
    const actor = actorNode(event);
    if (!actors.has(actor.id) && actors.size < 7) actors.set(actor.id, actor);
    const resource = resourceNode(event);
    if (resource) {
      const existing = resources.get(resource.id);
      if (existing) existing.count++;
      else if (resources.size < 14) resources.set(resource.id, resource);
    }
  };
  if (selected) include(selected);
  for (const event of records) include(event);
  return [...actors.values(), ...resources.values()];
}
