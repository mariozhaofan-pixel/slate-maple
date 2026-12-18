'use strict';

// Rebuild on each query so roster edits and library switches take effect immediately.
function localCastFilter(query) {
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().trim();
  const terms = normalize(query).split(/\s+/);
  const aliases = row => String(row.aka || '').split(/[、,，\/;；|\r\n]+/).map(normalize).filter(Boolean).join(' ');
  const people = new Map(S.set.chars.map(c => [c.name, aliases(c)]));
  const projects = new Map(S.set.projs.map(p => [p.id, aliases(p)]));
  return i => {
    const text = normalize([i.name,i.desc,i.label,...i.tags,...i.chars,CAT[i.cat]?.name,
      projOf(i.proj)?.name,projects.get(i.proj),...i.chars.map(name => people.get(name))].join(' '));
    return terms.every(term => text.includes(term));
  };
}

module.exports = function castSearch(html) {
  if (html.includes('function localCastFilter(')) return html;
  const previous = "if(S.q&&!S.aiHits){const q=S.q.toLowerCase();a=a.filter(i=>[i.name,i.desc,i.label,...i.tags,...i.chars,CAT[i.cat]?.name,projOf(i.proj)?.name].join(' ').toLowerCase().includes(q))}";
  const entry = 'function visible(){let a;';
  if (!html.includes(previous) || !html.includes(entry)) throw Error('Missing local search hook');
  const project = 'dir:safe(p.dir||p.name),c:typeof p.c';
  if (!html.includes(project)) throw Error('Missing project normalization hook');
  return html.replace(project, "dir:safe(p.dir||p.name),...(p.aka?{aka:String(p.aka)}:{}),c:typeof p.c")
    .replace(entry, () => localCastFilter.toString() + '\n' + entry)
    .replace(previous, 'if(S.q&&!S.aiHits)a=a.filter(localCastFilter(S.q));');
};
