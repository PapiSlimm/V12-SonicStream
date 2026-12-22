/**
 * Site Studio — SonicStream's Framer-class visual site editor (2026-09-22).
 *
 * Implements the WEB_BUILDER blueprint client-side:
 *   • Canvas rendering the live node tree; click-select, drag-reorder using
 *     the midpoint insertion-index algorithm, drop-from-palette.
 *   • Breakpoint manager (Desktop / Tablet / Mobile) — base styles inherit
 *     down; edits on smaller viewports write overrides only.
 *   • Property panel with Basic / Advanced tabs, interactive state layers
 *     (Hover / Pressed) and 3D transform knobs (rotate X/Y/Z, depth,
 *     perspective) that compile to hardware-accelerated CSS.
 *   • Undo/redo on the snapshot-pair pattern (drags commit once, on release).
 *   • CMS panel: collections + items, bound to the canvas via {{item.field}}
 *     and repeat lists.
 *   • Sandboxed live preview: server-compiled document rendered in an iframe
 *     with sandbox="" only (never allow-same-origin).
 *   • Save (auto-revisioned server-side) and one-click Publish to a live
 *     public URL under /sites/<subdomain>.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Monitor, Tablet, Smartphone, Undo2, Redo2, Save, Rocket, Eye, EyeOff,
  Trash2, Copy, Plus, Layers, Database, ChevronLeft, MousePointer2, Box, X,
} from 'lucide-react';
import {
  StudioNode, PageDoc, Breakpoint, StateLayer, PALETTE,
  findNode, findParent, updateNode, removeNode, insertChild, cloneWithIds,
  duplicateLinked, syncLinked, detachLinked, componentEligible,
  moveNode, reorderSibling, snapSpacing, isContainerNode,
  calculateInsertionIndex, calculateGridInsertionIndex, resolveNodeStyles, usePageHistory,
} from './studioCore';
import { validatePage } from '../../../../server/services/SiteCompiler';
import { draftKey, decodeBackup, encodeBackup, canRestore, writeBackup, type DraftBackup } from './draftRecovery';

const authHeaders = () => ({
  'Content-Type': 'application/json',
  // SONIC AUTH stores the JWT under 'sonic_token'. Reading 'token' sent an empty
  // Bearer on every /api/site-builder call, 401ing the entire Studio builder.
  Authorization: `Bearer ${localStorage.getItem('sonic_token') || localStorage.getItem('token') || ''}`,
});
const api = async (path: string, init?: RequestInit) => {
  const res = await fetch(`/api/site-builder${path}`, { headers: authHeaders(), ...init });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error || data?.message || `Request failed (${res.status})`),{status:res.status});
  if (data === null || typeof data !== 'object') throw new Error('Invalid Studio API response');
  return data;
};

const BP_WIDTH: Record<Breakpoint, string> = { base: '100%', tablet: '834px', mobile: '390px' };

/* ── canvas node renderer (design-time wrapper) ───────────────────────── */

const NodeView: React.FC<{
  node: StudioNode;
  bp: Breakpoint;
  stateLayer: StateLayer;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDropInto: (parentId: string, index: number, payload: { paletteType?: string; moveId?: string }) => void;
  onDragNode: (id: string) => void;
}> = ({ node, bp, stateLayer, selectedId, onSelect, onDropInto, onDragNode }) => {
  const [dropHint, setDropHint] = useState(false);
  const style: React.CSSProperties = useMemo(() =>
    resolveNodeStyles(node, bp, selectedId === node.id ? stateLayer : 'base') as React.CSSProperties,
    [node, bp, selectedId, stateLayer]);

  const isContainer = ['page', 'section', 'div', 'nav', 'form', 'list', 'listitem'].includes(node.type);
  const selected = selectedId === node.id;
  const p = node.props || {};

  const common = {
    'data-node-id': node.id,
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); onSelect(node.id); },
    draggable: node.id !== 'root',
    onDragStart: (e: React.DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.setData('application/x-move-node', node.id);
      onDragNode(node.id);
    },
    style: {
      ...style,
      outline: selected ? '2px solid #0d9488' : dropHint ? '2px dashed #8a5cf6' : '1px dashed rgba(139,144,165,0.18)',
      outlineOffset: '-1px',
      cursor: 'pointer',
      position: style.position || 'relative',
      minHeight: style.minHeight ?? (isContainer && !(node.children?.length) ? 56 : undefined),
    },
  };

  const containerDnD = isContainer ? {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); setDropHint(true); },
    onDragLeave: () => setDropHint(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setDropHint(false);
      const flexDir = (style.flexDirection as 'row' | 'column') || 'column';
      const cursor = { x: e.clientX, y: e.clientY };
      const rowLayout = style.display === 'grid' || (style.display === 'flex' && flexDir === 'row' && style.flexWrap === 'wrap');
      const index = rowLayout
        ? calculateGridInsertionIndex(Array.from(e.currentTarget.children).filter(el => (el as HTMLElement).dataset.nodeId).map(el => el.getBoundingClientRect()), cursor)
        : calculateInsertionIndex(e.currentTarget as HTMLElement, cursor, flexDir);
      const paletteType = e.dataTransfer.getData('application/x-palette');
      const moveId = e.dataTransfer.getData('application/x-move-node');
      onDropInto(node.id, index, { paletteType: paletteType || undefined, moveId: moveId || undefined });
    },
  } : {};

  const kids = (node.children || []).map((c) => (
    <NodeView key={c.id} node={c} bp={bp} stateLayer={stateLayer} selectedId={selectedId} onSelect={onSelect} onDropInto={onDropInto} onDragNode={onDragNode} />
  ));

  switch (node.type) {
    case 'page':
    case 'section': return <section {...common} {...containerDnD}>{kids}</section>;
    case 'div':
    case 'listitem':
    case 'list':    return <div {...common} {...containerDnD}>{kids}</div>;
    case 'nav':     return <nav {...common} {...containerDnD}>{kids}</nav>;
    case 'form':    return <form {...common} {...containerDnD} onSubmit={(e) => e.preventDefault()}>{kids}</form>;
    case 'heading': {
      const Tag = (`h${Math.min(3, Math.max(1, p.level || 2))}`) as 'h1' | 'h2' | 'h3';
      return <Tag {...common} style={common.style}>{p.text}</Tag>;
    }
    case 'text':    return <p {...common} style={common.style}>{p.text}</p>;
    case 'button':  return <button {...common} type="button">{p.text}</button>;
    case 'link':    return <a {...common} onClickCapture={(e) => e.preventDefault()}>{p.text}</a>;
    case 'image':   return <img {...common} src={p.src} alt={p.alt || ''} />;
    case 'video':   return <div {...common} style={{ ...common.style, background: '#12141f', display: 'grid', placeItems: 'center', minHeight: 160, color: '#8b90a5' }}>▶ video{p.src ? '' : ' (set source →)'}</div>;
    case 'input':   return <input {...common} placeholder={p.placeholder} readOnly />;
    case 'textarea':return <textarea {...common} placeholder={p.placeholder} readOnly />;
    case 'spacer':  return <div {...common} />;
    default:        return <div {...common}>{node.type}</div>;
  }
};

/* ── property panel field helpers ─────────────────────────────────────── */

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="block">
    <span className="text-[11px] uppercase tracking-wide text-gray-500">{label}</span>
    <div className="mt-1">{children}</div>
  </label>
);
const TextInput: React.FC<{ value: string; onChange: (v: string) => void; placeholder?: string }> = ({ value, onChange, placeholder }) => (
  <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)}
    className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-3 py-2 text-sm text-white focus:border-teal-500 outline-none" />
);
const Knob: React.FC<{ label: string; value: number; min: number; max: number; onChange: (v: number) => void; onCommit: () => void; unit?: string }> =
  ({ label, value, min, max, onChange, onCommit, unit = '°' }) => (
    <div>
      <div className="flex justify-between text-[11px] text-gray-500"><span>{label}</span><span className="text-gray-300">{value}{unit}</span></div>
      <input type="range" min={min} max={max} value={value}
        onChange={(e) => onChange(Number(e.target.value))} onMouseUp={onCommit} onTouchEnd={onCommit}
        className="w-full accent-teal-500" />
    </div>
  );

function parse3d(transform: string | undefined) {
  const g = (re: RegExp) => Number((transform || '').match(re)?.[1] || 0);
  return { rx: g(/rotateX\((-?\d+(?:\.\d+)?)deg\)/), ry: g(/rotateY\((-?\d+(?:\.\d+)?)deg\)/), rz: g(/rotateZ\((-?\d+(?:\.\d+)?)deg\)/), tz: g(/translateZ\((-?\d+(?:\.\d+)?)px\)/) };
}
const make3d = (v: { rx: number; ry: number; rz: number; tz: number }) =>
  (v.rx || v.ry || v.rz || v.tz) ? `translateZ(${v.tz}px) rotateX(${v.rx}deg) rotateY(${v.ry}deg) rotateZ(${v.rz}deg)` : '';

/* ── the studio ───────────────────────────────────────────────────────── */

export const StudioEditor: React.FC<{ onExit?: () => void; accountId?: string }> = ({ onExit, accountId }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [site, setSite] = useState<any>(null);
  const [pages, setPages] = useState<any[]>([]);
  const [pageId, setPageId] = useState<number | null>(null);
  const [collections, setCollections] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [newSubdomain, setNewSubdomain] = useState('');

  const history = usePageHistory({ tree: { id: 'root', type: 'page', children: [] } });
  const { doc, edit, update, commit, undo, redo, canUndo, canRedo, reset } = history;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bp, setBp] = useState<Breakpoint>('base');
  const [stateLayer, setStateLayer] = useState<StateLayer>('base');
  const [tab, setTab] = useState<'basic' | 'advanced'>('basic');
  const [leftTab, setLeftTab] = useState<'elements' | 'layers' | 'cms'>('elements');
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autosave, setAutosave] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [localBackup, setLocalBackup] = useState(false);
  const [recovery, setRecovery] = useState<DraftBackup | null>(null);
  const backupRef = useRef<{key: string; raw: string | null} | null>(null);
  const busy = useRef(false);
  const [revision, setRevision] = useState(0);
  const [savedDoc, setSavedDoc] = useState('');
  const dirty = pageId !== null && JSON.stringify(doc) !== savedDoc;
  const requestSequence = useRef(0);
  const [opening, setOpening] = useState(false);
  const dragNodeId = useRef<string | null>(null);

  const selected = selectedId ? findNode(doc.tree, selectedId) : null;
  const layer: StateLayer = stateLayer === 'base' ? bp : stateLayer;

  /* ── bootstrap ── */
  useEffect(() => { (async () => {
    try {
      const s = await api('/sites');
      if (s.length) await openSite(s[0]);
    } catch (e: any) { setLoadError(e.message); toast.error(e.message); }
    finally { setLoading(false); }
  })(); }, []); // eslint-disable-line

  const openSite = async (s: any) => {
    const [pgs, cols] = await Promise.all([api(`/sites/${s.id}/pages`), api(`/sites/${s.id}/collections`)]);
    setSite(s); setPages(pgs); setCollections(cols);
    if (pgs.length) await openPage(pgs[0].id);
  };
  const openPage = async (id: number, force = false) => {
    if (busy.current || opening || (!force && id === pageId)) return;
    if (dirty && !window.confirm(localBackup ? 'Leave the unsaved page? Only the last valid local backup can be recovered.' : 'Discard unsaved changes and load the saved page?')) return;
    const sequence = ++requestSequence.current;
    setOpening(true);
    try {
      const page = await api(`/pages/${id}`);
      if (sequence !== requestSequence.current) return;
      if (!page.layoutTree?.tree || !Number.isSafeInteger(Number(page.revision))) throw new Error('Invalid page response');
      backupRef.current = null;
      setRecovery(null);
      if (accountId) {
        try {
          const key = draftKey(accountId,id);
          const raw = localStorage.getItem(key);
          backupRef.current = {key,raw};
          const candidate = decodeBackup(raw,validatePage);
          if (candidate && JSON.stringify(candidate.doc) !== JSON.stringify(page.layoutTree)) setRecovery(candidate);
          else if (raw !== null && writeBackup(localStorage,key,raw,null)) backupRef.current.raw = null;
        } catch { toast.error('Local draft storage unavailable'); }
      }
      setPageId(id);
      setRevision(Number(page.revision));
      setSavedDoc(JSON.stringify(page.layoutTree));
      setConflict(false);
      reset(page.layoutTree); setSelectedId(null); setPreview(null);
    } catch (e: any) { if (sequence === requestSequence.current) toast.error(e.message); }
    finally { if (sequence === requestSequence.current) setOpening(false); }
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    const entry = backupRef.current;
    if (!entry || !localBackup || !pageId || opening || recovery || !accountId || entry.key !== draftKey(accountId,pageId)) return;
    try {
      const next = dirty ? encodeBackup(doc,revision,validatePage) : null;
      if (dirty && next === null) return; // keep last valid snapshot
      if (entry.raw === next) return;
      if (!writeBackup(localStorage,entry.key,entry.raw,next)) throw new Error('Draft changed in another tab');
      entry.raw = next;
    } catch {
      setLocalBackup(false);
      toast.error('Local backup paused — storage unavailable or changed in another tab');
    }
  }, [doc, revision, dirty, localBackup, opening, recovery, pageId, accountId]);

  const dismissRecovery = () => {
    const entry = backupRef.current;
    if (!entry) return;
    try {
      if (!writeBackup(localStorage,entry.key,entry.raw,null)) throw new Error('Backup changed');
      entry.raw = null; setRecovery(null);
    } catch { toast.error('Backup changed or storage unavailable; reopen the page'); }
  };
  const restoreRecovery = () => {
    if (!recovery || dirty || !canRestore(recovery,revision) || busy.current || opening) return;
    edit(() => recovery.doc); setRecovery(null); setLocalBackup(true);
    toast.success('Local draft restored; save to commit it');
  };
  const exportDraft = (value: PageDoc, name: string) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
    const a = document.createElement('a'); a.href=url; a.download=name; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  };
  const exportRecovery = () => { if(recovery) exportDraft(recovery.doc,'sonic-studio-recovery.json'); };
  const toggleBackup = (checked: boolean) => {
    if (checked && !window.confirm('Store unpublished page content in this browser? Only enable on a trusted device.')) return;
    if (!checked && !recovery) {
      const entry = backupRef.current;
      try { if(entry && writeBackup(localStorage,entry.key,entry.raw,null)) entry.raw=null; }
      catch { toast.error('Could not remove local backup'); }
    }
    setLocalBackup(checked);
  };

  const createSite = async () => {
    if (!newSubdomain.trim()) return toast.error('Pick a site address first');
    if (busy.current) return;
    busy.current = true; setSaving(true);
    try {
      const r = await api('/sites', { method: 'POST', body: JSON.stringify({ subdomain: newSubdomain, siteTitle: newSubdomain }) });
      toast.success('Site created');
      const s = await api('/sites');
      busy.current = false;
      await openSite(s.find((x: any) => x.id === r.id) || s[0]);
    } catch (e: any) { toast.error(e.message); }
    finally { busy.current = false; setSaving(false); }
  };

  /* ── canvas ops ── */
  const handleDropInto = useCallback((parentId: string, index: number, payload: { paletteType?: string; moveId?: string }) => {
    dragNodeId.current = null;
    if (busy.current || opening) return;
    const target = findNode(doc.tree,parentId);
    if (!target || !isContainerNode(target)) return;
    let next: StudioNode | null = null;
    let newSelection: string | undefined;
    if (payload.moveId) next = moveNode(doc.tree,payload.moveId,parentId,index);
    else if (payload.paletteType) {
      const item = PALETTE.find(pi => pi.type === payload.paletteType);
      if (!item) return;
      const node = item.make();
      next = insertChild(doc.tree,parentId,node,index);
      newSelection=node.id;
    }
    if (!next || next === doc.tree) return;
    const error = validatePage({...doc,tree:next})[0];
    if(error) { toast.error('Move blocked: '+error); return; }
    edit(d=>({...d,tree:next!}));
    if(newSelection) setSelectedId(newSelection);
  }, [doc, edit, opening]);

  const setProp = (key: string, value: any) => {
    if (!selectedId) return;
    update((d) => ({ ...d, tree: updateNode(d.tree, selectedId, (n) => ({ ...n, props: { ...n.props, [key]: value } })) }));
  };
  const setStyle = (key: string, value: string, discrete = false) => {
    if (!selectedId) return;
    const apply = (d: PageDoc): PageDoc => ({
      ...d,
      tree: updateNode(d.tree, selectedId, (n) => {
        const styles = { ...(n.styles || {}) };
        const layerMap = { ...(styles[layer] || {}) };
        if (value === '') delete layerMap[key]; else layerMap[key] = value;
        styles[layer] = layerMap;
        return { ...n, styles };
      }),
    });
    if (discrete) edit(apply); else update(apply);
  };
  const styleVal = (key: string): string => {
    return selected ? String(resolveNodeStyles(selected, bp, stateLayer)[key] ?? '') : '';
  };

  const deleteSelected = () => {
    if (!selectedId || selectedId === 'root') return;
    edit((d) => ({ ...d, tree: removeNode(d.tree, selectedId) }));
    setSelectedId(null);
  };
  const duplicateSelected = () => {
    if (!selectedId || selectedId === 'root') return;
    const parent = findParent(doc.tree, selectedId);
    const node = findNode(doc.tree, selectedId);
    if (!parent || !node) return;
    const idx = (parent.children || []).findIndex((c) => c.id === selectedId);
    const copy = cloneWithIds(node);
    const tree = insertChild(doc.tree,parent.id,copy,idx+1);
    const error=validatePage({...doc,tree})[0];
    if(error) { toast.error('Duplicate blocked: '+error); return; }
    edit(d=>({...d,tree}));
    setSelectedId(copy.id);
  };

  const reorderSelected = (direction: -1 | 1) => {
    if(!selectedId || busy.current || opening) return;
    const next=reorderSibling(doc.tree,selectedId,direction);
    if(next && !validatePage({...doc,tree:next}).length) edit(d=>({...d,tree:next}));
  };
  const snapSelectedSpacing = (step: 4 | 8 | 16) => {
    if(!selectedId || busy.current || opening) return;
    const tree=updateNode(doc.tree,selectedId,n=>({...n,styles:{...n.styles,[layer]:snapSpacing(n.styles?.[layer] || {},step)}}));
    if(!validatePage({...doc,tree}).length) edit(d=>({...d,tree}));
  };

  /* keyboard: undo/redo/delete */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement;
      const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName) || target?.isContentEditable;
      if (inField || busy.current || opening) return;
      if (e.altKey && !meta && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && selectedId) { e.preventDefault(); reorderSelected(e.key === 'ArrowUp' ? -1 : 1); }
      else if (meta && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (meta && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !inField) { e.preventDefault(); deleteSelected(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  /* ── save / preview / publish ── */
  const save = async (automatic = false) => {
    if (pageId == null || busy.current || opening || conflict) return;
    busy.current = true; setSaving(true);
    const snapshot = doc;
    try {
      const r = await api(`/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ layoutTree: snapshot, expectedRevision: revision }) });
      if (!Number.isSafeInteger(r.revision)) throw new Error('Invalid save revision response');
      setRevision(r.revision);
      setSavedDoc(JSON.stringify(snapshot));
      if (!automatic) toast.success('Saved — revision kept');
    } catch (e: any) { if (automatic || e.status===409) setAutosave(false); if(e.status===409) setConflict(true); toast.error(automatic ? 'Autosave paused: ' + e.message : e.message); }
    finally { busy.current = false; setSaving(false); }
  };
  useEffect(() => {
    if (!autosave || !dirty || saving || opening || recovery || conflict || busy.current) return;
    const timer = window.setTimeout(() => { void save(true); }, 1800);
    return () => window.clearTimeout(timer);
  }, [autosave, dirty, doc, revision, pageId, saving, opening, recovery, conflict]); // eslint-disable-line react-hooks/exhaustive-deps
  const showPreview = async () => {
    if (!pageId || opening || busy.current) return;
    const sequence = requestSequence.current;
    try {
      const r = await api(`/pages/${pageId}/preview`, { method: 'POST', body: JSON.stringify({ layoutTree: doc }) });
      if (sequence === requestSequence.current) setPreview(r.html);
    } catch (e: any) { toast.error(e.message); }
  };
  const publish = async () => {
    if (!pageId || !site || busy.current || opening || conflict) return;
    busy.current = true; setSaving(true);
    const snapshot = doc;
    try {
      // One transactional API call: draft save and *all* page publications
      // succeed together or the prior draft and live site remain unchanged.
      const r = await api(`/sites/${site.id}/publish`, { method: 'POST', body: JSON.stringify({ draft: { pageId, layoutTree: snapshot, expectedRevision: revision } }) });
      if (!r.success) throw new Error('Publish failed');
      if (!Number.isSafeInteger(r.revision)) throw new Error('Invalid save revision response');
      setRevision(r.revision);
      setSavedDoc(JSON.stringify(snapshot));
      toast.success(`Live at ${window.location.origin}${r.liveUrl}`);
      try { setPages(await api(`/sites/${site.id}/pages`)); } catch { toast.error('Published; could not refresh page list'); }
    } catch (e: any) { if(e.status===409){setConflict(true);setAutosave(false);} toast.error(e.message); }
    finally { busy.current = false; setSaving(false); }
  };

  const applyDesign = async (mode: 'tokens'|'component-copy'|'component-sync', sourceNodeId?: string) => {
    if(!site || !pageId || dirty || recovery || conflict || busy.current || opening) { toast.error('Save the source page and resolve local recovery first'); return; }
    busy.current=true; setSaving(true);
    try {
      const fresh=await api(`/sites/${site.id}/pages`);
      if(!Array.isArray(fresh) || !fresh.some((p:any)=>p.id===pageId && Number(p.revision)===revision)) throw new Error('Source page changed; reopen it first');
      const other=fresh.filter((p:any)=>p.id!==pageId);
      if(!other.length) throw new Error('Create another page first');
      let targetPageId: number | undefined;
      if(mode==='component-copy'){
        const answer=window.prompt('Copy linked component to page ID:\n'+other.map((p:any)=>`${p.id}: ${p.slug}`).join('\n'));
        if(answer===null) return;
        targetPageId=Number(answer.trim());
        if(!other.some((p:any)=>p.id===targetPageId)) throw new Error('Invalid target page');
      }
      const detail=mode==='tokens'?'Copy active source tokens to every other page? Matching tokens will be replaced.':mode==='component-copy'?'Append a linked copy to the target page?':'Replace matching linked instances on every other page?';
      if(!window.confirm(detail+' Draft changes only; no publication. Other open editors must reload before saving.')) return;
      const r=await api(`/sites/${site.id}/design-sync`,{method:'POST',body:JSON.stringify({mode,sourcePageId:pageId,sourceNodeId,targetPageId,expectedPages:fresh.map((p:any)=>({pageId:p.id,revision:Number(p.revision)}))})});
      if(!r.success || !Array.isArray(r.updated)) throw new Error('Invalid design sync response');
      toast.success(`Design updated on ${r.updated.length} page(s) — drafts only`);
      try {setPages(await api(`/sites/${site.id}/pages`));}catch{toast.error('Design saved; page list refresh failed');}
    }catch(e:any){toast.error(e.message);}
    finally{busy.current=false;setSaving(false);}
  };

  /* ── CMS ops ── */
  const addCollection = async () => {
    const name = prompt('Collection name (e.g. Shows, Releases, Posts):');
    if (!name || !site) return;
    const fieldsRaw = prompt('Fields, comma-separated:', 'title, text, date') || 'title, text';
    const fields = fieldsRaw.split(',').map((f) => f.trim().toLowerCase().replace(/[^a-z0-9_]/g, '')).filter(Boolean);
    try {
      await api(`/sites/${site.id}/collections`, { method: 'POST', body: JSON.stringify({ name, slug: name, fields }) });
      setCollections(await api(`/sites/${site.id}/collections`));
      toast.success('Collection created');
    } catch (e: any) { toast.error(e.message); }
  };
  const addItem = async (col: any) => {
    const fields: Record<string, string> = {};
    for (const f of col.fields || ['title', 'text']) {
      const v = prompt(`${col.name} — ${f}:`) ?? '';
      fields[f] = v;
    }
    try {
      await api(`/collections/${col.id}/items`, { method: 'POST', body: JSON.stringify({ fields }) });
      setCollections(await api(`/sites/${site.id}/collections`));
      toast.success('Item added');
    } catch (e: any) { toast.error(e.message); }
  };

  /* ── layers tree ── */
  const LayerRow: React.FC<{ n: StudioNode; depth: number }> = ({ n, depth }) => (
    <>
      <button onClick={() => setSelectedId(n.id)}
        className={`w-full text-left text-xs px-2 py-1.5 rounded truncate ${selectedId === n.id ? 'bg-teal-600/25 text-teal-300' : 'text-gray-400 hover:bg-white/5'}`}
        style={{ paddingLeft: 8 + depth * 12 }}>
        {n.type}{n.props?.text ? ` · ${String(n.props.text).slice(0, 18)}` : ''}
      </button>
      {(n.children || []).map((c) => <LayerRow key={c.id} n={c} depth={depth + 1} />)}
    </>
  );

  /* ── render ── */
  if (loading) return <div className="min-h-screen grid place-items-center bg-[#07080d] text-gray-400">Loading Site Studio…</div>;

  if (loadError) return <div className="min-h-screen grid place-items-center bg-[#07080d] text-white p-6"><div role="alert">{loadError} <button onClick={() => window.location.reload()} className="underline">Retry</button></div></div>;

  if (!site) return (
    <div className="min-h-screen grid place-items-center bg-[#07080d] text-white p-6">
      <div className="w-full max-w-md bg-[#0d0f17] border border-[#1d2130] rounded-2xl p-8 text-center">
        <Box className="mx-auto mb-3 text-teal-400" size={36} />
        <h1 className="text-2xl font-extrabold mb-1">Site Studio</h1>
        <p className="text-gray-400 text-sm mb-6">Name your site's address to start building.</p>
        <div className="flex gap-2">
          <TextInput value={newSubdomain} onChange={setNewSubdomain} placeholder="my-band" />
          <button onClick={createSite} disabled={saving || opening} className="bg-teal-600 hover:bg-teal-500 rounded-lg px-4 font-bold">Create</button>
        </div>
      </div>
    </div>
  );

  const t3d = parse3d(styleVal('transform'));

  return (
    <div className="h-screen flex flex-col bg-[#07080d] text-white overflow-hidden">
      {/* ── top bar ── */}
      <header className="flex items-center gap-2 px-3 h-12 border-b border-[#1d2130] bg-[#0b0d15] flex-none">
        {onExit && <button onClick={() => { if (!dirty || window.confirm(localBackup ? 'Leave the unsaved page? Only the last valid local backup can be recovered.' : 'Discard unsaved changes?')) onExit(); }} disabled={saving || opening} className="p-1.5 rounded hover:bg-white/10" title="Exit"><ChevronLeft size={16} /></button>}
        <span className="font-extrabold text-sm">Site Studio</span>
        <span className="text-xs text-gray-500">/{site.subdomain}</span>
        <select disabled={saving || opening} value={pageId ?? ''} onChange={(e) => openPage(Number(e.target.value))}
          className="ml-2 bg-[#12141f] border border-[#252a3d] rounded-lg text-xs px-2 py-1.5">
          {pages.map((p) => <option key={p.id} value={p.id}>{p.slug}{p.published ? ' ●' : ''}</option>)}
        </select>
        <button onClick={async () => { const slug = prompt('New page slug (e.g. shows):'); if (!slug) return; try { await api(`/sites/${site.id}/pages`, { method: 'POST', body: JSON.stringify({ slug, title: slug }) }); setPages(await api(`/sites/${site.id}/pages`)); toast.success('Page added'); } catch (e: any) { toast.error(e.message); } }}
          disabled={saving || opening} className="p-1.5 rounded hover:bg-white/10" title="Add page"><Plus size={15} /></button>

        <div className="mx-auto flex items-center gap-1 bg-[#12141f] rounded-lg p-1">
          {([['base', Monitor], ['tablet', Tablet], ['mobile', Smartphone]] as const).map(([b, Icon]) => (
            <button key={b} onClick={() => setBp(b as Breakpoint)}
              className={`p-1.5 rounded ${bp === b ? 'bg-teal-600 text-white' : 'text-gray-400 hover:text-white'}`}
              title={b === 'base' ? 'Desktop' : b}><Icon size={15} /></button>
          ))}
        </div>

        <button onClick={undo} disabled={!canUndo || saving || opening} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30" title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
        <button onClick={redo} disabled={!canRedo || saving || opening} className="p-1.5 rounded hover:bg-white/10 disabled:opacity-30" title="Redo (Ctrl+Y)"><Redo2 size={16} /></button>
        <button onClick={preview ? () => setPreview(null) : showPreview} className="p-1.5 rounded hover:bg-white/10" title="Preview">{preview ? <EyeOff size={16} /> : <Eye size={16} />}</button>
        <label className="flex items-center gap-1 text-[11px] text-gray-400" title="Save draft after 1.8 seconds without edits; never publishes"><input type="checkbox" checked={autosave} onChange={e => setAutosave(e.target.checked)} /> Autosave</label>
        {accountId && <label className="flex items-center gap-1 text-[11px] text-gray-400" title="Opt-in recovery on this trusted device"><input type="checkbox" checked={localBackup} disabled={!backupRef.current || opening} onChange={e => toggleBackup(e.target.checked)} /> Local backup</label>}
        <button onClick={() => void save()} disabled={saving || opening || !pageId || conflict} className="flex items-center gap-1.5 text-xs font-bold bg-[#12141f] border border-[#252a3d] rounded-lg px-3 py-1.5 hover:border-teal-500">
          <Save size={13} /> {saving ? 'Saving…' : dirty ? 'Save changes' : 'Save'}
        </button>
        <button onClick={publish} disabled={saving || opening || !pageId || conflict} className="flex items-center gap-1.5 text-xs font-bold bg-teal-600 hover:bg-teal-500 rounded-lg px-3 py-1.5">
          <Rocket size={13} /> Publish
        </button>
      </header>

      {conflict && <div role="alert" className="flex items-center flex-wrap gap-3 bg-red-950 text-red-100 px-3 py-2 text-xs">
        <span>Server revision changed. Export your edits, then reload the saved page before saving again.</span>
        <button className="underline" onClick={()=>exportDraft(doc,'sonic-studio-conflict.json')}>Export current draft</button>
        <button className="underline disabled:opacity-40" disabled={saving || opening || !pageId} onClick={()=>{if(pageId) void openPage(pageId,true);}}>Reload saved page</button>
      </div>}
      {recovery && <div role="status" className="flex items-center flex-wrap gap-3 bg-amber-950 text-amber-100 px-3 py-2 text-xs">
        <span>{canRestore(recovery,revision) ? 'Unsaved local draft found.' : 'Local draft is older than or differs from the server revision. Export it; automatic restore is blocked.'}</span>
        <button className="underline disabled:opacity-40" disabled={!canRestore(recovery,revision) || dirty || saving || opening} onClick={restoreRecovery}>Restore draft</button>
        <button className="underline" onClick={exportRecovery}>Export JSON</button>
        <button className="underline" onClick={() => { if(window.confirm('Permanently remove this browser backup?')) dismissRecovery(); }}>Discard backup</button>
      </div>}
      <div className="flex-1 flex min-h-0" style={{ pointerEvents: saving || opening ? 'none' : undefined }} onBlurCapture={() => commit()}>
        {/* ── left rail ── */}
        <aside className="w-56 border-r border-[#1d2130] bg-[#0b0d15] flex flex-col flex-none">
          <div className="flex border-b border-[#1d2130] text-[11px] font-bold">
            {([['elements', MousePointer2], ['layers', Layers], ['cms', Database]] as const).map(([tabId, Icon]) => (
              <button key={tabId} onClick={() => setLeftTab(tabId as any)}
                className={`flex-1 py-2.5 flex items-center justify-center gap-1 ${leftTab === tabId ? 'text-teal-400 border-b-2 border-teal-500' : 'text-gray-500'}`}>
                <Icon size={12} /> {tabId.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {leftTab === 'elements' && (
              <div className="grid grid-cols-2 gap-2">
                {PALETTE.map((item) => (
                  <button type="button" key={item.type + item.label} draggable
                    onClick={() => { const target=selected && isContainerNode(selected) ? selected : doc.tree; handleDropInto(target.id,target.children?.length || 0,{paletteType:item.type}); }}
                    onDragStart={(e) => e.dataTransfer.setData('application/x-palette', item.type === 'list' ? 'list' : item.type)}
                    className="bg-[#12141f] border border-[#252a3d] rounded-lg p-2.5 text-center cursor-grab hover:border-teal-500 select-none">
                    <div className="text-lg leading-none mb-1">{item.icon}</div>
                    <div className="text-[10px] text-gray-400">{item.label}</div>
                  </button>
                ))}
                <p className="col-span-2 text-[10px] text-gray-600 mt-1">Click to add to the selected container, or drag onto the canvas. Alt+↑/↓ reorders selected siblings.</p>
              </div>
            )}
            {leftTab === 'layers' && <LayerRow n={doc.tree} depth={0} />}
            {leftTab === 'cms' && (
              <div className="space-y-3">
                <button onClick={addCollection} className="w-full text-xs font-bold bg-[#12141f] border border-dashed border-[#2a2f42] rounded-lg py-2 hover:border-teal-500">+ New collection</button>
                {collections.map((c) => (
                  <div key={c.id} className="bg-[#12141f] border border-[#252a3d] rounded-lg p-2.5">
                    <div className="flex items-center justify-between">
                      <div><div className="text-xs font-bold">{c.name}</div><div className="text-[10px] text-gray-500">{`{{${c.slug}.field}}`} · {c.itemCount} items</div></div>
                      <button onClick={() => addItem(c)} className="text-[10px] bg-teal-600/20 text-teal-300 rounded px-2 py-1 font-bold">+ item</button>
                    </div>
                  </div>
                ))}
                {!collections.length && <p className="text-[10px] text-gray-600">Collections power dynamic content — create one (Shows, Releases…), add items, then set a CMS List's collection in the panel →</p>}
              </div>
            )}
          </div>
        </aside>

        {/* ── canvas ── */}
        <main className="flex-1 overflow-auto bg-[#07080d] p-6" onClick={() => setSelectedId(null)}>
          <div className="mx-auto transition-all duration-300 shadow-2xl rounded-xl overflow-hidden ring-1 ring-[#1d2130]"
            style={{ width: BP_WIDTH[bp], maxWidth: '100%', perspective: '1200px' }}>
            <NodeView node={doc.tree} bp={bp} stateLayer={stateLayer} selectedId={selectedId} onSelect={setSelectedId}
              onDropInto={handleDropInto} onDragNode={(id) => { dragNodeId.current = id; }} />
          </div>
        </main>

        {/* ── right panel ── */}
        <aside className="w-72 border-l border-[#1d2130] bg-[#0b0d15] flex flex-col flex-none">
          {!selected ? (
            <div className="p-4 text-xs text-gray-500">Select an element on the canvas to edit it. <br /><br />Breakpoint: <b className="text-gray-300">{bp === 'base' ? 'Desktop' : bp}</b>{bp !== 'base' && ' — edits here become responsive overrides.'}</div>
          ) : (
            <>
              <div className="px-3 py-2.5 border-b border-[#1d2130] flex items-center gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wide text-teal-400">{selected.type}</span>
                <span className="text-[10px] text-gray-600 truncate">#{selected.id}</span>
                <div className="ml-auto flex gap-1">
                  <button disabled={selected.id==='root'} onClick={()=>reorderSelected(-1)} aria-label="Move earlier" title="Move earlier (Alt+Up)" className="p-1 rounded hover:bg-white/10 disabled:opacity-30">↑</button>
                  <button disabled={selected.id==='root'} onClick={()=>reorderSelected(1)} aria-label="Move later" title="Move later (Alt+Down)" className="p-1 rounded hover:bg-white/10 disabled:opacity-30">↓</button>
                  <button onClick={duplicateSelected} className="p-1 rounded hover:bg-white/10" title="Duplicate"><Copy size={13} /></button>
                  <button onClick={deleteSelected} className="p-1 rounded hover:bg-red-500/20 text-red-400" title="Delete"><Trash2 size={13} /></button>
                </div>
              </div>

              {selected.id !== 'root' && <div className="px-3 py-2 text-[11px] text-gray-400 space-y-1 border-b border-[#1d2130]">
                <div>{selected.componentId ? 'Linked component · saved site pages' : 'Reusable component'}</div>
                <div className="flex flex-wrap gap-2">
                  <button className="text-teal-300 disabled:opacity-40" disabled={!componentEligible(doc.tree,selected.id)} onClick={() => {
                    const result=duplicateLinked(doc.tree,selected.id);
                    if(result && !validatePage({...doc,tree:result.tree}).length) { edit(d=>({...d,tree:result.tree})); setSelectedId(result.id); }
                    else toast.error('Component exceeds layout limits or is not eligible');
                  }}>Duplicate linked</button>
                  {selected.componentId && <>
                    <button className="text-teal-300" onClick={() => {
                      if(!window.confirm('Replace other linked instances on this page with this instance?')) return;
                      const tree=syncLinked(doc.tree,selected.id);
                      if(tree && !validatePage({...doc,tree}).length) edit(d=>({...d,tree}));
                      else toast.error('No eligible linked peers or layout limit reached');
                    }}>Sync peers</button>
                    <button className="text-teal-300 disabled:opacity-40" disabled={dirty || saving || !!recovery || conflict} onClick={()=>void applyDesign('component-copy',selected.id)}>Copy to page</button>
                    <button className="text-teal-300 disabled:opacity-40" disabled={dirty || saving || !!recovery || conflict} onClick={()=>void applyDesign('component-sync',selected.id)}>Sync other pages</button>
                    <button className="text-gray-300" onClick={() => edit(d=>({...d,tree:detachLinked(d.tree,selected.id)}))}>Detach</button>
                  </>}
                </div>
              </div>}
              {/* state layer selector */}
              <div className="px-3 pt-2 flex gap-1">
                {(['base', 'hover', 'pressed'] as const).map((sl) => (
                  <button key={sl} onClick={() => setStateLayer(sl)}
                    className={`text-[10px] font-bold rounded-full px-2.5 py-1 ${stateLayer === sl ? 'bg-purple-600/30 text-purple-300' : 'bg-[#12141f] text-gray-500'}`}>
                    {sl === 'base' ? (bp === 'base' ? 'Default' : bp) : sl}
                  </button>
                ))}
              </div>

              <div className="px-3 pt-2 flex gap-4 text-[11px] font-bold border-b border-[#1d2130]">
                {(['basic', 'advanced'] as const).map((tb) => (
                  <button key={tb} onClick={() => setTab(tb)}
                    className={`pb-2 ${tab === tb ? 'text-teal-400 border-b-2 border-teal-500' : 'text-gray-500'}`}>{tb.toUpperCase()}</button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {tab === 'basic' && (
                  <>
                    {['heading', 'text', 'button', 'link'].includes(selected.type) && (
                      <Field label="Text"><TextInput value={selected.props?.text || ''} onChange={(v) => setProp('text', v)} /></Field>
                    )}
                    {selected.type === 'heading' && (
                      <Field label="Level">
                        <select value={selected.props?.level || 2} onChange={(e) => { setProp('level', Number(e.target.value)); commit(); }}
                          className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-3 py-2 text-sm">
                          <option value={1}>H1</option><option value={2}>H2</option><option value={3}>H3</option>
                        </select>
                      </Field>
                    )}
                    {['button', 'link'].includes(selected.type) && (
                      <Field label="Link (URL)"><TextInput value={selected.props?.href || ''} onChange={(v) => setProp('href', v)} placeholder="https://… or #anchor" /></Field>
                    )}
                    {['image', 'video'].includes(selected.type) && (
                      <>
                        <Field label="Source URL"><TextInput value={selected.props?.src || ''} onChange={(v) => setProp('src', v)} /></Field>
                        {selected.type === 'image' && <Field label="Alt text (SEO)"><TextInput value={selected.props?.alt || ''} onChange={(v) => setProp('alt', v)} /></Field>}
                      </>
                    )}
                    {['input', 'textarea'].includes(selected.type) && (
                      <>
                        <Field label="Field name"><TextInput value={selected.props?.name || ''} onChange={(v) => setProp('name', v)} /></Field>
                        <Field label="Placeholder"><TextInput value={selected.props?.placeholder || ''} onChange={(v) => setProp('placeholder', v)} /></Field>
                      </>
                    )}
                    {selected.repeat !== undefined && (
                      <Field label="CMS collection">
                        <select value={selected.repeat || ''} onChange={(e) => { update((d) => ({ ...d, tree: updateNode(d.tree, selected.id, (n) => ({ ...n, repeat: e.target.value })) })); commit(); }}
                          className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-3 py-2 text-sm">
                          <option value="">— choose —</option>
                          {collections.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
                        </select>
                      </Field>
                    )}
                    <Field label="Background"><TextInput value={styleVal('background')} onChange={(v) => setStyle('background', v)} placeholder="#12141f or linear-gradient(…)" /></Field>
                    <Field label="Text color"><TextInput value={styleVal('color')} onChange={(v) => setStyle('color', v)} placeholder="#ffffff" /></Field>
                    <Field label="Font size"><TextInput value={styleVal('fontSize')} onChange={(v) => setStyle('fontSize', v)} placeholder="18px" /></Field>
                    <Field label="Padding"><TextInput value={styleVal('padding')} onChange={(v) => setStyle('padding', v)} placeholder="24px or 48px 24px" /></Field>
                    <Field label="Opacity"><TextInput value={styleVal('opacity')} onChange={(v) => setStyle('opacity', v)} placeholder="1" /></Field>
                    <Field label="Visibility">
                      <select value={styleVal('visibility') || 'visible'} onChange={(e) => { setStyle('visibility', e.target.value, true); }}
                        className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-3 py-2 text-sm">
                        <option value="visible">Visible</option><option value="hidden">Hidden</option>
                      </select>
                    </Field>
                  </>
                )}

                {tab === 'advanced' && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Margin"><TextInput value={styleVal('margin')} onChange={(v) => setStyle('margin', v)} placeholder="0 auto" /></Field>
                      <Field label="Width"><TextInput value={styleVal('width')} onChange={(v) => setStyle('width', v)} placeholder="100%" /></Field>
                      <Field label="Max width"><TextInput value={styleVal('maxWidth')} onChange={(v) => setStyle('maxWidth', v)} placeholder="1100px" /></Field>
                      <Field label="Height"><TextInput value={styleVal('height')} onChange={(v) => setStyle('height', v)} placeholder="auto" /></Field>
                      <Field label="Radius"><TextInput value={styleVal('borderRadius')} onChange={(v) => setStyle('borderRadius', v)} placeholder="12px" /></Field>
                      <Field label="Shadow"><TextInput value={styleVal('boxShadow')} onChange={(v) => setStyle('boxShadow', v)} placeholder="0 12px 40px rgba(0,0,0,.4)" /></Field>
                    </div>
                    {['section', 'div', 'nav', 'form', 'page', 'list', 'listitem'].includes(selected.type) && (
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Layout">
                          <select value={styleVal('display') || 'block'} onChange={e => setStyle('display', e.target.value, true)} className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-2 py-2 text-sm">
                            {['block','flex','grid','none'].map(v => <option key={v} value={v}>{v}</option>)}
                          </select>
                        </Field>
                        <Field label="Wrap"><select value={styleVal('flexWrap') || 'nowrap'} onChange={e => setStyle('flexWrap', e.target.value, true)} className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-2 py-2 text-sm"><option value="nowrap">No wrap</option><option value="wrap">Wrap</option></select></Field>
                        {styleVal('display') === 'grid' && <>
                          <Field label="Columns"><TextInput value={styleVal('gridTemplateColumns')} onChange={v => setStyle('gridTemplateColumns', v)} placeholder="repeat(3, minmax(0, 1fr))" /></Field>
                          <Field label="Rows"><TextInput value={styleVal('gridTemplateRows')} onChange={v => setStyle('gridTemplateRows', v)} placeholder="auto" /></Field>
                          <Field label="Row gap"><TextInput value={styleVal('rowGap')} onChange={v => setStyle('rowGap', v)} placeholder="16px" /></Field>
                          <Field label="Column gap"><TextInput value={styleVal('columnGap')} onChange={v => setStyle('columnGap', v)} placeholder="16px" /></Field>
                        </>}
                        <Field label="Direction">
                          <select value={styleVal('flexDirection') || 'column'} onChange={(e) => setStyle('flexDirection', e.target.value, true)}
                            className="w-full bg-[#12141f] border border-[#252a3d] rounded-lg px-2 py-2 text-sm">
                            <option value="column">Column</option><option value="row">Row</option>
                          </select>
                        </Field>
                        <Field label="Gap"><TextInput value={styleVal('gap')} onChange={(v) => setStyle('gap', v)} placeholder="16px" /></Field>
                        <Field label="Justify"><TextInput value={styleVal('justifyContent')} onChange={(v) => setStyle('justifyContent', v)} placeholder="center / space-between" /></Field>
                        <Field label="Align"><TextInput value={styleVal('alignItems')} onChange={(v) => setStyle('alignItems', v)} placeholder="center" /></Field>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      {(['gridColumn','gridRow','alignSelf','justifySelf','flexGrow','flexBasis'] as const).map(key => <Field key={key} label={key.replace(/[A-Z]/g, c => ' ' + c.toLowerCase())}><TextInput value={styleVal(key)} onChange={v => setStyle(key,v)} /></Field>)}
                    </div>
                    <button className="text-xs text-teal-300" onClick={() => { if (window.confirm('Reset all styles in this layer?')) edit(d => ({...d, tree: updateNode(d.tree, selected.id, n => { const styles = {...n.styles}; delete styles[layer]; return {...n, styles}; })})); }}>Reset current style layer</button>
                    <div className="flex flex-wrap gap-2 items-center text-[11px] text-gray-400">
                      <span>Snap explicit pixel spacing:</span>
                      {([4,8,16] as const).map(step=><button key={step} className="px-2 py-1 rounded border border-[#252a3d] text-teal-300" onClick={()=>snapSelectedSpacing(step)}>{step}px</button>)}
                    </div>
                    <Field label="Transition"><TextInput value={styleVal('transition')} onChange={(v) => setStyle('transition', v)} placeholder="transform .6s cubic-bezier(.16,1,.3,1)" /></Field>

                    {/* 3D knobs — the blueprint's spatial controls */}
                    <div className="bg-[#0f1120] border border-[#252a3d] rounded-xl p-3 space-y-2.5">
                      <div className="text-[11px] font-extrabold text-purple-300 uppercase tracking-wide">3D Space</div>
                      <Knob label="Rotate X" min={-60} max={60} value={t3d.rx} onChange={(v) => setStyle('transform', make3d({ ...t3d, rx: v }))} onCommit={commit} />
                      <Knob label="Rotate Y" min={-60} max={60} value={t3d.ry} onChange={(v) => setStyle('transform', make3d({ ...t3d, ry: v }))} onCommit={commit} />
                      <Knob label="Rotate Z" min={-45} max={45} value={t3d.rz} onChange={(v) => setStyle('transform', make3d({ ...t3d, rz: v }))} onCommit={commit} />
                      <Knob label="Depth (Z)" min={-200} max={200} value={t3d.tz} unit="px" onChange={(v) => setStyle('transform', make3d({ ...t3d, tz: v }))} onCommit={commit} />
                      {(t3d.rx || t3d.ry || t3d.rz || t3d.tz) ? (
                        <button onClick={() => { setStyle('transform', '', true); }} className="text-[10px] text-gray-500 hover:text-red-400">Reset 3D</button>
                      ) : null}
                    </div>

                    <Field label="Custom CSS value (advanced)">
                      <TextInput value={styleVal('transform')} onChange={(v) => setStyle('transform', v)} placeholder="transform value" />
                    </Field>
                  </>
                )}

                {selected.id === 'root' && (
                  <div className="bg-[#0f1120] border border-[#252a3d] rounded-xl p-3 space-y-2">
                    <div className="text-[11px] font-extrabold text-teal-300 uppercase tracking-wide">Page design tokens</div>
                    <p className="text-[11px] text-gray-400">Set a token, then use its var(--ss-…) reference in any style field. Tokens apply across this page.</p>
                    <button disabled={dirty || saving || !!recovery || conflict} className="text-xs text-teal-300 disabled:opacity-40" onClick={()=>void applyDesign('tokens')}>Apply saved tokens to other pages</button>
                    {([['--ss-accent' ,'#0d9488'],['--ss-surface','#ffffff'],['--ss-text','#12141f'],['--ss-space','16px'],['--ss-radius','12px']] as const).map(([key, fallback]) => {
                      const value = selected.styles?.base?.[key] || fallback;
                      const change = (v: string) => edit(d => ({...d, tree: updateNode(d.tree, 'root', n => ({...n, styles: {...n.styles, base: {...n.styles?.base, [key]:v}}}))}));
                      return <Field key={key} label={key}>{key === '--ss-space' || key === '--ss-radius'
                        ? <input aria-label={key} type="number" min={0} max={200} value={parseInt(value,10)} onChange={e => {if (e.target.value !== '') change(Math.max(0,Math.min(200,Math.round(Number(e.target.value)))) + 'px');}} className="w-full bg-[#12141f] rounded px-2 py-1" />
                        : <input aria-label={key} type="color" value={value} onChange={e => change(e.target.value)} />}
                        <button className="ml-2 text-[10px] text-teal-300" onClick={() => change(value)}>{selected.styles?.base?.[key] ? 'Set' : 'Activate'}</button>
                      </Field>;
                    })}
                  </div>
                )}
                {/* page-level SEO when root selected */}
                {selected.id === 'root' && (
                  <div className="bg-[#0f1120] border border-[#252a3d] rounded-xl p-3 space-y-2">
                    <div className="text-[11px] font-extrabold text-teal-300 uppercase tracking-wide">Page SEO</div>
                    <Field label="Page title"><TextInput value={doc.title || ''} onChange={(v) => update((d) => ({ ...d, title: v }))} /></Field>
                    <Field label="Meta description"><TextInput value={doc.metaDescription || ''} onChange={(v) => update((d) => ({ ...d, metaDescription: v }))} /></Field>
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      </div>

      {/* ── sandboxed preview overlay (allow-scripts ONLY; never same-origin) ── */}
      {preview && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm p-6 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-bold">Live preview — compiled by the secure engine</span>
            <button onClick={() => setPreview(null)} className="p-2 rounded-lg bg-white/10 hover:bg-white/20"><X size={16} /></button>
          </div>
          <iframe title="Site preview" sandbox="" referrerPolicy="no-referrer"
            srcDoc={preview} className="flex-1 w-full rounded-xl bg-white" />
        </div>
      )}
    </div>
  );
};

export default StudioEditor;
