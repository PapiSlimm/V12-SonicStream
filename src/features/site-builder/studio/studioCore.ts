/**
 * Site Studio shared types + history store (2026-09-22).
 * Mirrors the server's SiteCompiler node schema, and implements the
 * blueprint's snapshot-pair history pattern: high-frequency edits mutate
 * `present` freely; a checkpoint is committed only on discrete gesture ends,
 * so dragging never floods the undo stack.
 */
import { useCallback, useReducer } from 'react';

export type Breakpoint = 'base' | 'tablet' | 'mobile';
export type StateLayer = Breakpoint | 'hover' | 'pressed';

export interface StudioNode {
  id: string;
  type: string;
  props?: {
    text?: string; src?: string; href?: string; alt?: string; level?: number;
    formId?: string; placeholder?: string; name?: string; poster?: string;
  };
  styles?: Partial<Record<StateLayer, Record<string, string>>>;
  freeLayout?: boolean;
  componentId?: string;
  repeat?: string;
  children?: StudioNode[];
}

export interface PageDoc {
  title?: string;
  metaDescription?: string;
  ogImage?: string;
  tree: StudioNode;
}

/* ── tree utilities ───────────────────────────────────────────────────── */

export const genId = (p: string) => `${p}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

export function findNode(root: StudioNode, id: string): StudioNode | null {
  if (root.id === id) return root;
  for (const c of root.children || []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

export function findParent(root: StudioNode, id: string): StudioNode | null {
  for (const c of root.children || []) {
    if (c.id === id) return root;
    const hit = findParent(c, id);
    if (hit) return hit;
  }
  return null;
}

export function updateNode(root: StudioNode, id: string, fn: (n: StudioNode) => StudioNode): StudioNode {
  if (root.id === id) return fn({ ...root });
  if (!root.children) return root;
  return { ...root, children: root.children.map((c) => updateNode(c, id, fn)) };
}

export function removeNode(root: StudioNode, id: string): StudioNode {
  if (!root.children) return root;
  return {
    ...root,
    children: root.children.filter((c) => c.id !== id).map((c) => removeNode(c, id)),
  };
}

export function insertChild(root: StudioNode, parentId: string, node: StudioNode, index: number): StudioNode {
  return updateNode(root, parentId, (p) => {
    const children = [...(p.children || [])];
    children.splice(Math.max(0, Math.min(index, children.length)), 0, node);
    return { ...p, children };
  });
}

export const isContainerNode = (node: StudioNode) => ['page','section','div','nav','form','list','listitem'].includes(node.type);

/** Move to an insertion slot in the original target list; never lose a node if the target is invalid. */
export function moveNode(root: StudioNode, id: string, targetId: string, index: number): StudioNode | null {
  const node = findNode(root,id), parent = findParent(root,id), target = findNode(root,targetId);
  if (!node || !parent || !target || !isContainerNode(target) || findNode(node,targetId) || !Number.isInteger(index)) return null;
  const oldIndex = (parent.children || []).findIndex(c=>c.id===id);
  const slot = Math.max(0,Math.min(index,target.children?.length || 0));
  const adjusted = parent.id===targetId && oldIndex < slot ? slot-1 : slot;
  if(parent.id===targetId && oldIndex===adjusted) return root;
  return insertChild(removeNode(root,id),targetId,node,adjusted);
}
export function reorderSibling(root: StudioNode,id: string,direction: -1 | 1): StudioNode | null {
  const parent=findParent(root,id);
  if(!parent || (direction !== -1 && direction !== 1)) return null;
  const index=(parent.children || []).findIndex(c=>c.id===id);
  if(index+direction<0 || index+direction >= (parent.children?.length || 0)) return null;
  return moveNode(root,id,parent.id,index+(direction===1?2:-1));
}
const SPACING_KEYS = new Set(['gap','rowGap','columnGap','padding','paddingTop','paddingRight','paddingBottom','paddingLeft','margin','marginTop','marginRight','marginBottom','marginLeft']);
/** Snap explicit pixel spacing only. Preserve CSS variables, percentages and multi-unit values. */
export function snapSpacing(styles: Record<string,string>, step: 4 | 8 | 16): Record<string,string> {
  if (![4,8,16].includes(step)) return styles;
  const next={...styles};
  for(const [key,value] of Object.entries(styles)) {
    if(!SPACING_KEYS.has(key) || typeof value !== 'string') continue;
    const parts=value.trim().split(/\s+/);
    if(parts.length > 4 || parts.some(v=> !/^-?(?:\d+(?:\.\d+)?|\.\d+)px$/.test(v) || Math.abs(parseFloat(v))>100000)) continue;
    next[key]=parts.map(v => Math.round(parseFloat(v)/step)*step+'px').join(' ');
  }
  return next;
}

/** Deep-clone a node with fresh ids (duplicate action). */
export function cloneWithIds(node: StudioNode): StudioNode {
  const copy = { ...node };
  delete copy.componentId; // ordinary duplication is independent
  return {
    ...copy,
    id: genId(node.type),
    ...(node.type === 'form' ? { props: { ...node.props, formId: genId('f') } } : {}),
    children: (node.children || []).map(cloneWithIds),
  };
}

/** Components are concrete page-local instances, not runtime references.
 * Exclude forms, CMS repeats, and nested component groups from explicit sync.
 */
export function componentEligible(root: StudioNode, id: string): boolean {
  const target = findNode(root, id);
  if (!target || id === root.id) return false;
  for (let p = findParent(root, id); p; p = findParent(root, p.id)) {
    if (p.componentId || p.repeat || p.type === 'form') return false;
  }
  const safe = (n: StudioNode, top: boolean): boolean =>
    n.type !== 'form' && !n.repeat && (top || !n.componentId) && (n.children || []).every(c => safe(c, false));
  return safe(target, true);
}
export function duplicateLinked(root: StudioNode, id: string): {tree: StudioNode; id: string} | null {
  const source = findNode(root, id), parent = findParent(root, id);
  if (!source || !parent || !componentEligible(root, id)) return null;
  const group = source.componentId || genId('cmp');
  const clone = {...cloneWithIds(source), componentId: group};
  const linked = updateNode(root, id, n => ({...n, componentId: group}));
  return {tree: insertChild(linked, parent.id, clone, (parent.children || []).findIndex(c => c.id === id) + 1), id: clone.id};
}
export function syncLinked(root: StudioNode, id: string): StudioNode | null {
  const source = findNode(root, id);
  if (!source?.componentId || !componentEligible(root,id)) return null;
  const peers: StudioNode[] = [];
  const collect = (n: StudioNode) => { if(n.componentId === source.componentId && n.id !== id) peers.push(n); (n.children || []).forEach(collect); };
  collect(root);
  if (!peers.length || peers.some(n => !componentEligible(root,n.id))) return null;
  return peers.reduce((tree, peer) => updateNode(tree, peer.id, () => {
    const copy = cloneWithIds(source);
    return {...copy, id: peer.id, componentId: source.componentId};
  }), root);
}
export function detachLinked(root: StudioNode, id: string): StudioNode {
  return updateNode(root,id,n => { delete n.componentId; return n; });
}

/* ── the blueprint's insertion-index algorithm (midpoint scan) ────────── */

export function calculateInsertionIndex(
  dropZone: HTMLElement,
  cursor: { x: number; y: number },
  flexDirection: 'row' | 'column' = 'column'
): number {
  const siblings = Array.from(dropZone.children).filter(
    (el) => (el as HTMLElement).dataset?.nodeId
  ) as HTMLElement[];
  if (siblings.length === 0) return 0;
  for (let i = 0; i < siblings.length; i++) {
    const rect = siblings[i].getBoundingClientRect();
    const center = flexDirection === 'row' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    const pos = flexDirection === 'row' ? cursor.x : cursor.y;
    if (pos < center) return i;
  }
  return siblings.length;
}

/** Responsive and selected interaction state match the compiler cascade. */
export function resolveNodeStyles(node: StudioNode, bp: Breakpoint, state: StateLayer = 'base'): Record<string, string> {
  const s = node.styles || {};
  return { ...s.base, ...(bp !== 'base' ? s.tablet : {}), ...(bp === 'mobile' ? s.mobile : {}),
    ...(state === 'hover' || state === 'pressed' ? s.hover : {}), ...(state === 'pressed' ? s.pressed : {}) };
}

/** Row-major grid / wrapped-row insertion: choose the nearest visual row, then its midpoint. */
export function calculateGridInsertionIndex(rects: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>[], cursor: {x:number;y:number}): number {
  if (!rects.length) return 0;
  let nearest = 0;
  const distance = (r: typeof rects[number]) => Math.max(r.top - cursor.y, 0, cursor.y - r.bottom);
  for (let i = 1; i < rects.length; i++) if (distance(rects[i]) < distance(rects[nearest])) nearest = i;
  const row = rects[nearest];
  const members = rects.map((r,i) => ({r,i})).filter(({r}) => r.top < row.bottom && r.bottom > row.top);
  for (const {r,i} of members) if (cursor.x < r.left + r.width / 2) return i;
  return (members.at(-1)?.i ?? nearest) + 1;
}

/* ── history store (past / present / future) ──────────────────────────── */

interface HistoryState { present: PageDoc; past: PageDoc[]; future: PageDoc[]; pending: PageDoc | null }
type HistoryAction =
  | { type: 'update' | 'edit'; fn: (doc: PageDoc) => PageDoc }
  | { type: 'commit' | 'undo' | 'redo' }
  | { type: 'reset'; doc: PageDoc };
export const initialHistory = (doc: PageDoc): HistoryState => ({ present: doc, past: [], future: [], pending: null });
const same = (a: PageDoc, b: PageDoc) => JSON.stringify(a) === JSON.stringify(b);
function checkpoint(state: HistoryState): HistoryState {
  if (!state.pending) return state;
  return { ...state, pending: null, past: same(state.pending, state.present) ? state.past : [...state.past.slice(-59), state.pending] };
}
export function historyReducer(state: HistoryState, action: HistoryAction): HistoryState {
  switch (action.type) {
    case 'reset': return initialHistory(action.doc);
    case 'update': {
      const next = action.fn(state.present);
      if (same(next, state.present)) return state;
      return { ...state, present: next, pending: state.pending ?? state.present, future: [] };
    }
    case 'commit': return checkpoint(state);
    case 'edit': {
      const base = checkpoint(state);
      const next = action.fn(base.present);
      if (same(next, base.present)) return base;
      return { present: next, past: [...base.past.slice(-59), base.present], future: [], pending: null };
    }
    case 'undo': {
      const base = checkpoint(state);
      if (!base.past.length) return base;
      return { present: base.past[base.past.length - 1], past: base.past.slice(0,-1), future: [base.present, ...base.future], pending: null };
    }
    case 'redo': {
      const base = checkpoint(state);
      if (!base.future.length) return base;
      return { present: base.future[0], past: [...base.past.slice(-59), base.present], future: base.future.slice(1), pending: null };
    }
  }
}
export function usePageHistory(initial: PageDoc) {
  const [state, dispatch] = useReducer(historyReducer, initial, initialHistory);
  const edit = useCallback((fn: (doc: PageDoc) => PageDoc) => dispatch({ type:'edit', fn }), []);
  const update = useCallback((fn: (doc: PageDoc) => PageDoc) => dispatch({ type:'update', fn }), []);
  const commit = useCallback(() => dispatch({ type:'commit' }), []);
  const undo = useCallback(() => dispatch({ type:'undo' }), []);
  const redo = useCallback(() => dispatch({ type:'redo' }), []);
  const reset = useCallback((doc: PageDoc) => dispatch({ type:'reset', doc }), []);
  return { doc: state.present, edit, update, commit, undo, redo, reset,
    canUndo: state.past.length > 0 || !!state.pending, canRedo: state.future.length > 0 };
}

/* ── element palette definitions ──────────────────────────────────────── */

export interface PaletteItem {
  type: string;
  label: string;
  icon: string;
  make: () => StudioNode;
}

export const PALETTE: PaletteItem[] = [
  { type: 'section', label: 'Section', icon: '▭', make: (): StudioNode => ({ id: genId('sec'), type: 'section', styles: { base: { padding: '48px 24px', display: 'flex', flexDirection: 'column', gap: '16px' } }, children: [] }) },
  { type: 'div', label: 'Stack', icon: '⿲', make: (): StudioNode => ({ id: genId('stack'), type: 'div', styles: { base: { display: 'flex', flexDirection: 'row', gap: '16px', flexWrap: 'wrap' } }, children: [] }) },
  { type: 'heading', label: 'Heading', icon: 'H', make: (): StudioNode => ({ id: genId('h'), type: 'heading', props: { text: 'Heading', level: 2 }, styles: { base: { fontSize: '36px', fontWeight: '800' }, mobile: { fontSize: '26px' } } }) },
  { type: 'text', label: 'Text', icon: '¶', make: (): StudioNode => ({ id: genId('t'), type: 'text', props: { text: 'Write something great.' }, styles: { base: { fontSize: '16px', lineHeight: '1.6', color: '#c7cad6' } } }) },
  { type: 'button', label: 'Button', icon: '⬢', make: (): StudioNode => ({ id: genId('btn'), type: 'button', props: { text: 'Click me', href: '#' }, styles: { base: { background: '#0d9488', color: '#ffffff', padding: '12px 24px', borderRadius: '10px', fontWeight: '700', width: 'fit-content' }, hover: { transform: 'translateY(-2px)' }, pressed: { transform: 'scale(0.97)' } } }) },
  { type: 'image', label: 'Image', icon: '🖼', make: (): StudioNode => ({ id: genId('img'), type: 'image', props: { src: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=1200&q=70', alt: 'Studio' }, styles: { base: { width: '100%', borderRadius: '14px', objectFit: 'cover', aspectRatio: '16/9' } } }) },
  { type: 'video', label: 'Video', icon: '▶', make: (): StudioNode => ({ id: genId('vid'), type: 'video', props: { src: '' }, styles: { base: { width: '100%', borderRadius: '14px' } } }) },
  { type: 'nav', label: 'Navbar', icon: '☰', make: (): StudioNode => ({ id: genId('nav'), type: 'nav', styles: { base: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 24px' } }, children: [ { id: genId('brand'), type: 'heading', props: { text: 'Brand', level: 3 }, styles: { base: { fontSize: '20px', fontWeight: '800' } } }, { id: genId('links'), type: 'div', styles: { base: { display: 'flex', gap: '20px' } }, children: [ { id: genId('l'), type: 'link', props: { text: 'Music', href: '#music' }, styles: { base: { color: '#c7cad6' }, hover: { color: '#ffffff' } } }, { id: genId('l'), type: 'link', props: { text: 'Shows', href: '#shows' }, styles: { base: { color: '#c7cad6' }, hover: { color: '#ffffff' } } } ] } ] }) },
  { type: 'form', label: 'Form', icon: '✉', make: (): StudioNode => ({ id: genId('form'), type: 'form', props: { formId: genId('f') }, styles: { base: { display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '420px' } }, children: [ { id: genId('in'), type: 'input', props: { name: 'email', placeholder: 'you@email.com' }, styles: { base: { padding: '12px 14px', borderRadius: '10px', border: '1px solid #2a2f42', background: '#12141f', color: '#fff' } } }, { id: genId('ta'), type: 'textarea', props: { name: 'message', placeholder: 'Your message…' }, styles: { base: { padding: '12px 14px', borderRadius: '10px', border: '1px solid #2a2f42', background: '#12141f', color: '#fff', minHeight: '110px' } } }, { id: genId('sub'), type: 'button', props: { text: 'Send' }, styles: { base: { background: '#0d9488', color: '#fff', padding: '12px 20px', borderRadius: '10px', fontWeight: '700' } } } ] }) },
  { type: 'spacer', label: 'Spacer', icon: '↕', make: (): StudioNode => ({ id: genId('sp'), type: 'spacer', styles: { base: { height: '48px' } } }) },
  { type: 'list', label: 'CMS List', icon: '⚏', make: (): StudioNode => ({ id: genId('rep'), type: 'div', repeat: '', styles: { base: { display: 'flex', flexDirection: 'column', gap: '14px' } }, children: [ { id: genId('card'), type: 'div', styles: { base: { padding: '18px', background: '#12141f', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '6px' } }, children: [ { id: genId('ct'), type: 'heading', props: { text: '{{item.title}}', level: 3 }, styles: { base: { fontSize: '20px', fontWeight: '700' } } }, { id: genId('cd'), type: 'text', props: { text: '{{item.text}}' }, styles: { base: { color: '#8b90a5' } } } ] } ] }) },
];
