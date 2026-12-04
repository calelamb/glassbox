const queryKeys = ['run', 'event', 'at', 'zoom'];

function readSelection(query) {
  const params = new URLSearchParams(query);
  const selection = {};
  for (const key of queryKeys) {
    const value = params.get(key);
    if (value && value.length <= 512) selection[key] = value;
  }
  if (selection.zoom && !/^[1-4]$/.test(selection.zoom)) delete selection.zoom;
  if (selection.at && Number.isNaN(Date.parse(selection.at))) delete selection.at;
  if (!selection.run && (selection.event || selection.at)) {
    throw new Error('An event or timestamp needs a run.');
  }
  return selection;
}

function parseSelection(input, origin) {
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    if (url.origin !== origin || url.pathname !== '/' || url.username || url.password) {
      throw new Error('Use a Glassbox link from the configured local companion.');
    }
    return readSelection(url.search);
  }
  const [run, event, extra] = trimmed.split(/\s+/, 3);
  if (!run || extra) throw new Error('Enter a run ID and optionally an event ID.');
  const query = new URLSearchParams({run});
  if (event) query.set('event', event);
  const selection = readSelection(query);
  if (!selection.run || (event && !selection.event)) throw new Error('Run or event ID is too long.');
  return selection;
}

function viewerUrl(origin, selection, embedded) {
  const url = new URL('/', origin);
  for (const key of queryKeys) {
    if (selection[key]) url.searchParams.set(key, selection[key]);
  }
  if (embedded) url.searchParams.set('embedded', '1');
  return url.href;
}

module.exports = {readSelection, parseSelection, viewerUrl};
