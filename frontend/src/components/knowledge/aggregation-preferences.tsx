import { GraphPreferencesPanel } from './graph-preferences';
import { createContext, useContext, useEffect, useRef, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, SlidersHorizontal } from 'lucide-react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { buildCategoryColorMap } from '@/lib/graph-color';
import { base, read, dimensionsQuery, useChildren, useFolderTitle } from './util';

const DEFAULT_EXPANSION_THRESHOLD = '10';

type DirectoryOptions = { orders: Record<string, string[]>; show_files: boolean; threshold: number; hidden_folders: string[] };
type PreferencesValue = {
  relatedThreshold: string;
  setRelatedThreshold: (value: string) => void;
  showFiles: boolean;
  setShowFiles: (show: boolean) => void;
  hiddenFolders: ReadonlySet<string> | undefined;
  saveHiddenFolders: (folders: string[], onSuccess: () => void, onError: (error: Error) => void) => void;
  directorySettingsBusy: boolean;
  directorySettingsError?: Error | null;
  orders: Record<string, string[]>;
  save: (scope: string, order?: string[]) => void;
};
const Preferences = createContext<PreferencesValue>({
  relatedThreshold: DEFAULT_EXPANSION_THRESHOLD, setRelatedThreshold: () => {},
  showFiles: true, setShowFiles: () => {}, hiddenFolders: new Set(), saveHiddenFolders: () => {},
  directorySettingsBusy: false, orders: {}, save: () => {},
});

export function AggregationPreferences({ domain, children }: { domain: string; children: ReactNode }) {
  const client = useQueryClient();
  const queryKey = ['directory-settings',domain];
  const url = base+'/'+encodeURIComponent(domain)+'/directory-settings';
  const query = useQuery({queryKey, queryFn:({signal})=>read<DirectoryOptions>(url,signal), staleTime:Infinity});
  const change = useMutation({ scope:{id:url}, mutationFn:async (patch:object) => {
    const response = await fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(typeof error?.detail === 'string' ? error.detail : '目录设置保存失败');
    }
    return await response.json() as DirectoryOptions;
  },onSuccess:options=>client.setQueryData(queryKey,options)});
  const [editingThreshold, editThreshold] = useState<string>();
  const relatedThreshold = editingThreshold ?? String(query.data?.threshold ?? DEFAULT_EXPANSION_THRESHOLD);
  function setRelatedThreshold(value:string) {
    editThreshold(value);
    if(value!=='') change.mutate({threshold:Number(value)},{onSuccess:()=>editThreshold(undefined)});
  }
  const save = (scope:string,order?:string[])=>change.mutate({scope,order:order ?? null});
  const setShowFiles = (value:boolean)=>change.mutate({show_files:value});
  const hiddenFolders = useMemo(() => query.isPending ? undefined : new Set(query.data?.hidden_folders),
    [query.isPending, query.data?.hidden_folders]);
  const saveHiddenFolders = (folders: string[], onSuccess: () => void, onError: (error: Error) => void) =>
    change.mutate({hidden_folders: folders}, {onSuccess, onError});
  return <Preferences.Provider value={{
    orders:query.data?.orders ?? {},save,showFiles:query.data?.show_files ?? true,setShowFiles,relatedThreshold,
    setRelatedThreshold, hiddenFolders, saveHiddenFolders, directorySettingsBusy: query.isPending || change.isPending,
    directorySettingsError: query.error ?? change.error,
  }}>
    {children}
  </Preferences.Provider>;
}

export function useRelatedExpansionThreshold() {
  const { relatedThreshold } = useContext(Preferences);
  return Number(relatedThreshold || DEFAULT_EXPANSION_THRESHOLD);
}

export function useAggregationOrders() {
  return useContext(Preferences).orders;
}

export function useDirectoryVisibility() {
  const { showFiles, setShowFiles, hiddenFolders } = useContext(Preferences);
  return { showFiles, setShowFiles, hiddenFolders };
}

function HiddenFoldersSetting() {
  const { hiddenFolders, saveHiddenFolders, directorySettingsBusy } = useContext(Preferences);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  return <div className="hidden-folders-setting">
    <label htmlFor="knowledge-hidden-folders">隐藏文件夹</label>
    <textarea id="knowledge-hidden-folders" rows={3} placeholder="/附件"
      aria-describedby="knowledge-hidden-folders-hint" disabled={directorySettingsBusy}
      value={draft ?? [...(hiddenFolders ?? [])].join('\n')} onChange={e => { setDraft(e.target.value); setError(''); }} />
    <small id="knowledge-hidden-folders-hint">每行填写一个相对于业务域根目录的路径。清空并保存可恢复显示。</small>
    <button type="button" disabled={draft === undefined || directorySettingsBusy} onClick={() => {
      if (draft === undefined) return;
      setError('');
      saveHiddenFolders(draft.split('\n').map(path => path.trim()).filter(Boolean),
        () => setDraft(undefined), failure => setError(failure.message));
    }}>保存隐藏文件夹</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function useAggregation(domain: string, folder: string, enabled = true) {
  const scope = folder.replace(/^\/+|\/+$/g, '');
  const query = useQuery({ ...dimensionsQuery(domain, scope), enabled });
  const allowed = query.data?.chain ?? [];
  const { orders, save } = useContext(Preferences);
  const saved = orders[scope];
  const order = Array.isArray(saved) ? saved.filter(field => allowed.includes(field)) : allowed;
  return { allowed, order, query, save: (next?: string[]) => save(scope, next) };
}

export function useSubjectCatalog(domain: string) {
  const { order } = useAggregation(domain, '/');
  const directory = useChildren(domain, '/', order);
  const folders = directory.data?.pages[0]?.folders;
  return useMemo(() => ({
    colors: buildCategoryColorMap((folders ?? []).map(folder => folder.id)),
    titles: new Map((folders ?? []).map(folder => [folder.id, folder.title])),
  }), [folders]);
}

export function AggregationPanel({ domain, folder }: { domain: string; folder: string }) {
  const panel = useRef<HTMLDetailsElement>(null);
  const { showFiles, setShowFiles } = useDirectoryVisibility();
  const { relatedThreshold, setRelatedThreshold, directorySettingsError } = useContext(Preferences);
  const { allowed, order, query, save } = useAggregation(domain, folder);
  const folderTitle = useFolderTitle(domain, folder);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (panel.current?.open && !panel.current.contains(event.target as Node)) panel.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && panel.current?.open) {
        panel.current.open = false;
        panel.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  function move(i: number, step: number) {
    const next = [...order];
    [next[i], next[i + step]] = [next[i + step], next[i]];
    save(next);
  }
  return <details ref={panel} className="knowledge-aggregation-panel">
    <summary title="聚合维度"><SlidersHorizontal size={16} aria-hidden="true" /><span className="sr-only">聚合维度</span></summary>
    <div className="knowledge-aggregation-options">
      <div className="aggregation-panel-title">
        <strong>聚合维度</strong>
        <span title={folderTitle}>{folderTitle}</span>
      </div>
      {directorySettingsError && <p role="alert">{directorySettingsError.message}</p>}
      {query.error ? <p role="alert">{query.error.message}</p> : query.isPending ? <p>正在加载维度…</p> :
        allowed.length === 0 ? <p>工作台尚未配置可用维度。</p> : <>
          <p className="aggregation-panel-hint">从上到下按顺序分组</p>
          <div className="aggregation-field-list">
          {[...order, ...allowed.filter(field => !order.includes(field))].map(field => {
            const i = order.indexOf(field);
            return <div key={field} className="aggregation-field-row">
              <label><input type="checkbox" checked={i >= 0} onChange={e => save(e.target.checked ? [...order, field] : order.filter(f => f !== field))} /> <span>{field}</span></label>
              {i >= 0 && <span className="aggregation-order-actions">
                <button type="button" aria-label={'上移 ' + field} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
                <button type="button" aria-label={'下移 ' + field} disabled={i === order.length - 1} onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
              </span>}
            </div>;
          })}
          </div>
          <div className="aggregation-panel-footer">
            <span>已启用 {order.length} / {allowed.length}</span>
            <button type="button" onClick={() => save()}>恢复默认</button>
          </div>
        </>}
      <label className="aggregation-directory-files">
        <input type="checkbox" checked={showFiles} onChange={e => setShowFiles(e.target.checked)} /> 目录树显示文件
      </label>
      <HiddenFoldersSetting key={domain} />
      <div className="related-expansion-setting">
        <label htmlFor="related-expansion-threshold">关联页面自动展开阈值</label>
        <input id="related-expansion-threshold" type="number" min={0} step={1} inputMode="numeric"
          value={relatedThreshold} aria-describedby="related-expansion-hint"
          onChange={e => { if (/^\d*$/.test(e.target.value)) setRelatedThreshold(e.target.value); }}
          onBlur={() => { if (relatedThreshold === '') setRelatedThreshold(DEFAULT_EXPANSION_THRESHOLD); }} />
        <small id="related-expansion-hint">关联数低于阈值时展开全部分组，0 表示关闭。</small>
      </div>
      <GraphPreferencesPanel key={domain} domain={domain} />
    </div>
  </details>;
}
