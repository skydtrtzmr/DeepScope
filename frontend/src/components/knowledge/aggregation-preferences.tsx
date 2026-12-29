import { GraphPreferences, GraphPreferencesPanel, PreferenceNumber, useBrowserPreferences, useGraphPreferences } from './graph-preferences';
import { createContext, useContext, useEffect, useRef, useMemo, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, SlidersHorizontal } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { folderColors } from '@/lib/graph-color';
import { base, read, dimensionsQuery, useChildren, useFolderTitle } from './util';

const DEFAULT_EXPANSION_THRESHOLD = 10;

type DirectoryOptions = { orders: Record<string, string[]>; show_files: boolean; threshold: number; hidden_folders: string[] };
type PreferencesValue = {
  relatedThreshold: number;
  setRelatedThreshold: (value: number) => void;
  showFiles: boolean;
  setShowFiles: (show: boolean) => void;
  hiddenFolders: ReadonlySet<string> | undefined;
  directorySettingsError?: Error | null;
  orders: Record<string, string[]>;
  save: (scope: string, order?: string[]) => void;
};
const Preferences = createContext<PreferencesValue>({
  relatedThreshold: DEFAULT_EXPANSION_THRESHOLD, setRelatedThreshold: () => {},
  showFiles: true, setShowFiles: () => {}, hiddenFolders: new Set(),
  orders: {}, save: () => {},
});

export function AggregationPreferences({ domain, children }: { domain: string; children: ReactNode }) {
  const prefs = useBrowserPreferences(domain);
  const { data: local, update } = prefs;
  const directoryQuery = useQuery({ queryKey: ['directory-settings', domain], queryFn: ({signal}) => read<DirectoryOptions>(base+'/'+encodeURIComponent(domain)+'/directory-settings', signal), staleTime: Infinity });
  const relatedThreshold = local.threshold ?? directoryQuery.data?.threshold ?? DEFAULT_EXPANSION_THRESHOLD;
  const setRelatedThreshold = (threshold: number) => update({ threshold });
  const orders = useMemo(() => ({ ...directoryQuery.data?.orders, ...local.orders }), [directoryQuery.data, local.orders]);
  function save(scope: string, order?: string[]) {
    const next = { ...local.orders };
    if (order === undefined) delete next[scope];
    else next[scope] = order;
    update({ orders: next });
  }
  const setShowFiles = (value:boolean)=>update({showFiles:value});
  const hiddenFolders = useMemo(() => directoryQuery.isPending ? undefined : new Set(directoryQuery.data?.hidden_folders), [directoryQuery.isPending, directoryQuery.data?.hidden_folders]);
  return <GraphPreferences.Provider value={prefs}><Preferences.Provider value={{
    orders,save,showFiles:local.showFiles ?? directoryQuery.data?.show_files ?? true,setShowFiles,relatedThreshold,
    setRelatedThreshold, hiddenFolders,
    directorySettingsError: directoryQuery.error,
  }}>
    {children}
  </Preferences.Provider></GraphPreferences.Provider>;
}

export function useRelatedExpansionThreshold() {
  const { relatedThreshold } = useContext(Preferences);
  return relatedThreshold;
}

export function useAggregationOrders() {
  return useContext(Preferences).orders;
}

export function useDirectoryVisibility() {
  const { showFiles, setShowFiles, hiddenFolders } = useContext(Preferences);
  return { showFiles, setShowFiles, hiddenFolders };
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
  const root = directory.data?.pages[0];
  return useMemo(() => {
    const folders = root?.folders ?? [];
    const titles = new Map(Object.entries(root?.folder_titles ?? {}));
    for (const folder of folders) titles.set(folder.id, folder.title);
    return { colors: folderColors(folders.map(folder => folder.id), [...titles.keys()]), titles };
  }, [root]);
}

export function AggregationPanel({ domain, folder }: { domain: string; folder: string }) {
  const { temporary } = useGraphPreferences();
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
    <summary title="图谱偏好设置"><SlidersHorizontal size={16} aria-hidden="true" /><span className="sr-only">图谱偏好设置</span></summary>
    <div className="knowledge-aggregation-options">
      <div className="preference-heading">
        <strong>图谱偏好设置</strong>
        <small role="status">{temporary ? '浏览器限制了存储，更改仅在当前页面生效' : '更改即时生效，按业务域保存在当前浏览器'}</small>
      </div>
      <section className="knowledge-preference-section">
      <div className="aggregation-panel-title">
        <strong>聚合维度</strong>
        <span title={folderTitle}>{folderTitle}</span>
      </div>
      {directorySettingsError && <p role="alert">{directorySettingsError.message}</p>}
      {query.error ? <p role="alert">{query.error.message}</p> : query.isPending ? <p>正在加载维度…</p> :
        allowed.length === 0 ? <p>工作台尚未配置可用维度。</p> : <>
          <p className="aggregation-panel-hint">仅对当前目录生效，按从上到下的顺序分组</p>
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
      </section>
      <section className="knowledge-preference-section">
        <strong>目录与关联页面</strong>
        <label className="preference-check">
          <input type="checkbox" checked={showFiles} onChange={e => setShowFiles(e.target.checked)} />目录树显示文件
        </label>
        <PreferenceNumber label="关联页面自动展开阈值" min={0} value={relatedThreshold} change={setRelatedThreshold} />
        <small>关联数低于阈值时展开全部分组，0 表示关闭。</small>
      </section>
      <GraphPreferencesPanel />
    </div>
  </details>;
}
